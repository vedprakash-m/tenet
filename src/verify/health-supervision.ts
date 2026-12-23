import { jcs, sha256 } from "../core/hash.js";

export type SupervisionScope = {
	digest: string;
	files: Array<{ path: string; source_sha256: string }>;
	modules: Array<{ id: string; units?: string[] }>;
};

export type SupervisionBinding = {
	repository: string;
	run_id: string;
	attempt: number;
	check: string;
	slot?: string;
	tested_commit: string;
	base_commit: string;
	executable_sha256: string;
	config_sha256: string;
	expected_scope: SupervisionScope;
	expected_edge_digest?: string;
};

export type RunnerReceipt = {
	schema_version: 1;
	capability: "built-in-verifier";
	repository: string;
	run_id: string;
	attempt: number;
	check: string;
	slot?: string;
	tested_commit: string;
	base_commit: string;
	executable_sha256: string;
	config_sha256: string;
	report_sha256: string;
	expected_scope_sha256: string;
	files: Array<{ path: string; source_sha256: string }>;
	modules: Array<{ id: string; files_parsed: number; edge_count: number; units?: Array<{ id: string; completed: boolean }> }>;
	edge_digest?: string;
};

export type SupervisionFinding = { code: string; message: string; fix: string };
export type SupervisionAdmission = {
	coverage: { complete: boolean; analyzed_paths: string[]; analyzed_modules: string[] };
	findings: SupervisionFinding[];
};

const digestPattern = /^sha256:[a-f0-9]{64}$/;
const ascii = (left: string, right: string): number => Buffer.compare(Buffer.from(left), Buffer.from(right));
const unique = <T,>(values: T[], key: (value: T) => string): boolean =>
	values.every((value, index) => index === 0 || ascii(key(values[index - 1]!), key(value)) < 0);
const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((entry) => typeof entry === "string");
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const digest = (value: string): string => value.startsWith("sha256:") ? value : `sha256:${value}`;
const rawDigest = (value: unknown): string | undefined => typeof value === "string" && /^(?:sha256:)?[a-f0-9]{64}$/.test(value) ? digest(value) : undefined;

export function canonicalEdgeDigest(edges: Array<{ from: string; to: string }>): string {
	const uniqueEdges = [...new Set(edges.map(({ from, to }) => jcs([from, to])))].sort(ascii);
	return "sha256:" + sha256(jcs(uniqueEdges.map((entry) => JSON.parse(entry) as [string, string])));
}

export function admitRunnerReceipt(
	bundleCheck: { name: string; slot?: string; report_sha256: string },
	pinned: SupervisionBinding,
	receipt: unknown,
): SupervisionAdmission {
	const findings: SupervisionFinding[] = [];
	const coverage = { complete: false, analyzed_paths: [] as string[], analyzed_modules: [] as string[] };
	const refuse = (message: string) => findings.push({ code: "TN-HEALTH-PROVENANCE", message, fix: "Use the protected check and its matching receipt." });
	const missing = (message: string) => findings.push({ code: "TN-GATE-UNKNOWN", message, fix: "Run every required unit under protected supervision and retry." });
	if (!object(receipt)) {
		missing("The protected runner receipt is unavailable.");
		return { coverage, findings };
	}
	const slot = (value: unknown) => value === undefined ? "report" : value;
	if (receipt.schema_version !== 1 || receipt.capability !== "built-in-verifier") refuse("The runner receipt has an unverified capability or schema.");
	const bindings: Record<string, unknown> = {
		repository: pinned.repository, run_id: pinned.run_id, attempt: pinned.attempt, check: pinned.check,
		slot: slot(pinned.slot), tested_commit: pinned.tested_commit, base_commit: pinned.base_commit,
		executable_sha256: pinned.executable_sha256, config_sha256: pinned.config_sha256,
		expected_scope_sha256: pinned.expected_scope.digest,
	};
	for (const [key, expected] of Object.entries(bindings)) {
		if ((key === "slot" ? slot(receipt[key]) : receipt[key]) !== expected) refuse(`Runner receipt ${key} does not match the pinned check.`);
	}
	if (bundleCheck.name !== pinned.check || slot(bundleCheck.slot) !== slot(pinned.slot)) refuse("The report check or slot does not match the pinned check.");
	const reportDigest = rawDigest(bundleCheck.report_sha256);
	if (!reportDigest || receipt.report_sha256 !== reportDigest) refuse("The runner receipt report digest does not match the report bytes.");
	if (!digestPattern.test(pinned.expected_scope.digest)) refuse("The pinned expected scope digest is invalid.");
	if (pinned.expected_edge_digest !== undefined && receipt.edge_digest !== pinned.expected_edge_digest) refuse("The protected edge digest does not match the expected graph.");
	if (pinned.expected_scope.modules.length && (!rawDigest(receipt.edge_digest) || receipt.edge_digest !== rawDigest(receipt.edge_digest))) missing("The protected edge extraction digest is unavailable.");
	const files = receipt.files;
	if (!Array.isArray(files)) missing("Protected file observations are unavailable.");
	else {
		const valid = files.every((file) => object(file) && typeof file.path === "string" && rawDigest(file.source_sha256) === file.source_sha256);
		if (!valid || !unique(files.filter((file) => object(file) && typeof file.path === "string"), (file) => file.path as string)) refuse("Protected files are malformed, duplicated or not canonically ordered.");
		const observed = new Map<string, string>();
		for (const file of files) if (object(file) && typeof file.path === "string" && typeof file.source_sha256 === "string") observed.set(file.path, file.source_sha256);
		for (const file of pinned.expected_scope.files) {
			if (observed.get(file.path) !== file.source_sha256) missing(`The protected runner did not observe ${file.path} at its pinned source digest.`);
		}
		if (observed.size !== pinned.expected_scope.files.length || [...observed.keys()].some((name) => !pinned.expected_scope.files.some((file) => file.path === name))) refuse("The protected file scope differs from the pinned scope.");
		coverage.analyzed_paths = [...observed.keys()].sort(ascii);
	}
	const modules = receipt.modules;
	if (!Array.isArray(modules)) missing("Protected module observations are unavailable.");
	else {
		const valid = modules.every((module) => object(module) && typeof module.id === "string" && count(module.files_parsed) && count(module.edge_count));
		if (!valid || !unique(modules.filter((module) => object(module) && typeof module.id === "string"), (module) => module.id as string)) refuse("Protected modules are malformed, duplicated or not canonically ordered.");
		const observed = new Map<string, Record<string, unknown>>();
		for (const module of modules) if (object(module) && typeof module.id === "string") observed.set(module.id, module);
		for (const module of pinned.expected_scope.modules) {
			const actual = observed.get(module.id);
			if (!actual) { missing(`The protected runner did not observe module ${module.id}.`); continue; }
			const units = module.units;
			if (units !== undefined) {
				const completed = actual.units;
				if (!Array.isArray(completed)) { missing(`The protected units for ${module.id} are unavailable.`); continue; }
				const validUnits = completed.every((unit) => object(unit) && typeof unit.id === "string" && unit.completed === true);
				if (!validUnits || !unique(completed.filter((unit) => object(unit) && typeof unit.id === "string"), (unit) => unit.id as string)) refuse(`The protected units for ${module.id} are malformed or not canonically ordered.`);
				const names = completed.filter((unit) => object(unit) && unit.completed === true && typeof unit.id === "string").map((unit) => unit.id as string);
				if (strings(units) && (names.length !== units.length || units.some((unit) => !names.includes(unit)))) missing(`A required protected unit for ${module.id} did not complete.`);
			}
		}
		if (observed.size !== pinned.expected_scope.modules.length || [...observed.keys()].some((name) => !pinned.expected_scope.modules.some((module) => module.id === name))) refuse("The protected module scope differs from the pinned scope.");
		coverage.analyzed_modules = [...observed.keys()].sort(ascii);
	}
	coverage.complete = findings.length === 0;
	return { coverage, findings };
}
