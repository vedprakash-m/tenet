import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { confine } from "../core/fs.js";
import { jcs, sha256 } from "../core/hash.js";
import { readHealthReport } from "../reports/health.js";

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
	modules: Array<{
		id: string;
		files_parsed: number;
		edge_count: number;
		units?: Array<{ id: string; completed: boolean }>;
	}>;
	edge_digest?: string;
};

export type SupervisionFinding = { code: string; message: string; fix: string };
export type SupervisionAdmission = {
	coverage: {
		complete: boolean;
		analyzed_paths: string[];
		analyzed_modules: string[];
	};
	findings: SupervisionFinding[];
};

export type SupervisionCommand = {
	executable: string;
	args: string[];
	config: Uint8Array;
	report_path?: string;
};
export type SupervisionResult = {
	report: Buffer | null;
	runner_receipt: RunnerReceipt | null;
	findings: SupervisionFinding[];
};

const digestPattern = /^sha256:[a-f0-9]{64}$/;
const ascii = (left: string, right: string): number =>
	Buffer.compare(Buffer.from(left), Buffer.from(right));
const unique = <T>(values: T[], key: (value: T) => string): boolean =>
	values.every(
		(value, index) =>
			index === 0 || ascii(key(values[index - 1]!), key(value)) < 0,
	);
const object = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown): value is string[] =>
	Array.isArray(value) && value.every((entry) => typeof entry === "string");
const count = (value: unknown): value is number =>
	typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const digest = (value: string): string =>
	value.startsWith("sha256:") ? value : `sha256:${value}`;
const rawDigest = (value: unknown): string | undefined =>
	typeof value === "string" && /^(?:sha256:)?[a-f0-9]{64}$/.test(value)
		? digest(value)
		: undefined;

export function canonicalEdgeDigest(
	edges: Array<{ from: string; to: string }>,
): string {
	const uniqueEdges = [
		...new Set(edges.map(({ from, to }) => jcs([from, to]))),
	].sort(ascii);
	return (
		"sha256:" +
		sha256(
			jcs(uniqueEdges.map((entry) => JSON.parse(entry) as [string, string])),
		)
	);
}

export function admitRunnerReceipt(
	bundleCheck: { name: string; slot?: string; report_sha256: string },
	pinned: SupervisionBinding,
	receipt: unknown,
): SupervisionAdmission {
	const findings: SupervisionFinding[] = [];
	const coverage = {
		complete: false,
		analyzed_paths: [] as string[],
		analyzed_modules: [] as string[],
	};
	const refuse = (message: string) =>
		findings.push({
			code: "TN-HEALTH-PROVENANCE",
			message,
			fix: "Use the protected check and its matching receipt.",
		});
	const missing = (message: string) =>
		findings.push({
			code: "TN-GATE-UNKNOWN",
			message,
			fix: "Run every required unit under protected supervision and retry.",
		});
	if (!object(receipt)) {
		missing("The protected runner receipt is unavailable.");
		return { coverage, findings };
	}
	return admitReceiptFields(bundleCheck, pinned, receipt, coverage, findings);
}

export async function superviseHealthCheck(
	scope: SupervisionScope,
	command: SupervisionCommand,
	context: { cwd: string; binding: SupervisionBinding; timeout_ms?: number },
): Promise<SupervisionResult> {
	const findings: SupervisionFinding[] = [];
	const refuse = (message: string) =>
		findings.push({
			code: "TN-HEALTH-PROVENANCE",
			message,
			fix: "Use the protected check and its matching pinned executable and configuration.",
		});
	const missing = (message: string) =>
		findings.push({
			code: "TN-GATE-UNKNOWN",
			message,
			fix: "Run every required unit under protected supervision and retry.",
		});
	const result = (
		report: Buffer | null = null,
		receipt: RunnerReceipt | null = null,
	): SupervisionResult => ({ report, runner_receipt: receipt, findings });
	if (scope.digest !== context.binding.expected_scope.digest) {
		refuse("The supplied scope does not match the pinned check.");
		return result();
	}
	let executable: string;
	try {
		executable = "sha256:" + sha256(await readFile(command.executable));
	} catch {
		missing("The pinned checker executable could not be read.");
		return result();
	}
	if (executable !== context.binding.executable_sha256) {
		refuse(
			"The checker executable digest does not match the pinned executable.",
		);
		return result();
	}
	const config = "sha256:" + sha256(command.config);
	if (config !== context.binding.config_sha256) {
		refuse(
			"The checker configuration digest does not match the pinned configuration.",
		);
		return result();
	}
	for (const file of scope.files) {
		try {
			const filename = await confine(file.path, context.cwd);
			if ("sha256:" + sha256(await readFile(filename)) !== file.source_sha256) {
				refuse(
					`The source digest for ${file.path} differs from the pinned scope.`,
				);
			}
		} catch {
			missing(`The pinned source ${file.path} could not be read.`);
		}
	}
	if (findings.length) return result();
	const run = await protectedCommand(
		command,
		context.cwd,
		context.timeout_ms ?? 30 * 60_000,
	);
	if (run.error || run.exitCode !== 0) {
		missing(
			run.error ??
				`The protected checker exited ${run.exitCode ?? "without a code"}.`,
		);
		return result(run.report);
	}
	const files = new Map<string, string>();
	const modules = new Map<
		string,
		{
			id: string;
			files_parsed: number;
			edge_count: number;
			units: Map<string, boolean>;
		}
	>();
	const edges: Array<{ from: string; to: string }> = [];
	let edgeObserved = false;
	for (const event of run.events) {
		if (!object(event)) {
			refuse("Protected telemetry is malformed.");
			continue;
		}
		if (
			event.type === "file" &&
			typeof event.path === "string" &&
			typeof event.source_sha256 === "string"
		) {
			const expected = scope.files.find((file) => file.path === event.path);
			if (
				!expected ||
				expected.source_sha256 !== event.source_sha256 ||
				(files.has(event.path) && files.get(event.path) !== event.source_sha256)
			)
				refuse(
					`The protected file observation for ${event.path} differs from the pinned scope.`,
				);
			else files.set(event.path, event.source_sha256);
		} else if (
			event.type === "unit" &&
			typeof event.module === "string" &&
			typeof event.id === "string" &&
			event.completed === true
		) {
			const expected = scope.modules.find(
				(module) => module.id === event.module,
			);
			if (
				!expected ||
				(expected.units !== undefined && !expected.units.includes(event.id))
			) {
				refuse(`An unpinned protected unit was observed for ${event.module}.`);
				continue;
			}
			const module = modules.get(event.module) ?? {
				id: event.module,
				files_parsed: 0,
				edge_count: 0,
				units: new Map<string, boolean>(),
			};
			if (module.units.has(event.id)) {
				refuse(
					`The protected unit ${event.id} was observed twice for ${event.module}.`,
				);
				continue;
			}
			module.units.set(event.id, true);
			if (event.files_parsed !== undefined) {
				if (!count(event.files_parsed)) {
					refuse(`The parser count for ${event.module} is invalid.`);
					continue;
				}
				module.files_parsed += event.files_parsed;
			}
			if (event.edges !== undefined) {
				if (
					!Array.isArray(event.edges) ||
					event.edges.some(
						(edge) =>
							!object(edge) ||
							typeof edge.from !== "string" ||
							typeof edge.to !== "string",
					)
				) {
					refuse(`The protected edges for ${event.module} are invalid.`);
					continue;
				}
				edgeObserved = true;
				for (const edge of event.edges)
					edges.push({ from: edge.from as string, to: edge.to as string });
				module.edge_count += event.edges.length;
			}
			modules.set(event.module, module);
		} else
			refuse(
				"Protected telemetry contains an invalid or incomplete observation.",
			);
	}
	if (findings.length) return result(run.report);
	const edgeDigest =
		scope.modules.length && edgeObserved
			? canonicalEdgeDigest(edges)
			: undefined;
	if (scope.modules.length && !edgeDigest)
		missing("The protected edge extraction did not report its observations.");
	if (scope.modules.length && edgeDigest && run.report) {
		try {
			const parsed = readHealthReport("tenet-health-json", run.report);
			const reported =
				"entries" in parsed
					? parsed.entries.flatMap((entry) =>
							entry.kind === "finding_set" && entry.architecture_graph
								? entry.architecture_graph.edges.map((edge) => ({
										from: edge.from_module,
										to: edge.to_module,
									}))
								: [],
						)
					: [];
			if (
				!("entries" in parsed) ||
				!parsed.entries.some(
					(entry) => entry.kind === "finding_set" && entry.architecture_graph,
				)
			)
				missing("The checker did not return an architecture graph.");
			else if (canonicalEdgeDigest(reported) !== edgeDigest)
				refuse("The protected edge digest differs from the checker report.");
		} catch {
			missing("The checker did not return a readable health report.");
		}
	}
	if (findings.length) return result(run.report);
	const receipt: RunnerReceipt = {
		schema_version: 1,
		capability: "built-in-verifier",
		repository: context.binding.repository,
		run_id: context.binding.run_id,
		attempt: context.binding.attempt,
		check: context.binding.check,
		slot: context.binding.slot ?? "report",
		tested_commit: context.binding.tested_commit,
		base_commit: context.binding.base_commit,
		executable_sha256: executable,
		config_sha256: config,
		report_sha256: "sha256:" + sha256(run.report ?? Buffer.alloc(0)),
		expected_scope_sha256: scope.digest,
		files: [...files]
			.map(([path, source_sha256]) => ({ path, source_sha256 }))
			.sort((left, right) => ascii(left.path, right.path)),
		modules: [...modules.values()]
			.map((module) => ({
				id: module.id,
				files_parsed: module.files_parsed,
				edge_count: module.edge_count,
				units: [...module.units]
					.map(([id, completed]) => ({ id, completed }))
					.sort((left, right) => ascii(left.id, right.id)),
			}))
			.sort((left, right) => ascii(left.id, right.id)),
		...(edgeDigest ? { edge_digest: edgeDigest } : {}),
	};
	const admission = admitRunnerReceipt(
		{
			name: context.binding.check,
			...(context.binding.slot !== undefined
				? { slot: context.binding.slot }
				: {}),
			report_sha256: receipt.report_sha256,
		},
		context.binding,
		receipt,
	);
	findings.push(...admission.findings);
	return result(run.report, admission.coverage.complete ? receipt : null);
}

async function protectedCommand(
	command: SupervisionCommand,
	cwd: string,
	timeout: number,
): Promise<{
	exitCode: number | null;
	report: Buffer | null;
	events: unknown[];
	error?: string;
}> {
	const child = spawn(command.executable, command.args, {
		cwd,
		shell: false,
		windowsHide: true,
		stdio: ["ignore", "pipe", "pipe", "pipe"],
	});
	const stdout: Buffer[] = [];
	const stderr: Buffer[] = [];
	const telemetry: Buffer[] = [];
	let size = 0;
	let oversized = false;
	const capture = (target: Buffer[], chunk: Buffer) => {
		size += chunk.length;
		if (size > 50 * 1024 * 1024) oversized = true;
		else target.push(chunk);
	};
	child.stdout?.on("data", (chunk: Buffer) => capture(stdout, chunk));
	child.stderr?.on("data", (chunk: Buffer) => capture(stderr, chunk));
	child.stdio[3]?.on("data", (chunk: Buffer) => capture(telemetry, chunk));
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		child.kill();
	}, timeout);
	try {
		const code = await new Promise<number | null>((resolve, reject) => {
			child.once("error", reject);
			child.once("close", resolve);
		});
		if (timedOut || oversized)
			return {
				exitCode: code,
				report: null,
				events: [],
				error: timedOut
					? "The protected checker timed out."
					: "The protected checker output exceeded 50 MB.",
			};
		const events = Buffer.concat(telemetry)
			.toString("utf8")
			.split(/\r?\n/)
			.filter(Boolean);
		if (events.length > 20_000)
			return {
				exitCode: code,
				report: null,
				events: [],
				error: "The protected checker emitted more than 20,000 observations.",
			};
		const parsed = events.map((line) => JSON.parse(line) as unknown);
		const report = command.report_path
			? await readFile(await confine(command.report_path, cwd))
			: Buffer.concat(stdout);
		return { exitCode: code, report, events: parsed };
	} catch (error) {
		return {
			exitCode: null,
			report: null,
			events: [],
			error: `The protected checker or its telemetry failed: ${String(error)}`,
		};
	} finally {
		clearTimeout(timer);
	}
}
function admitReceiptFields(
	bundleCheck: { name: string; slot?: string; report_sha256: string },
	pinned: SupervisionBinding,
	receipt: Record<string, unknown>,
	coverage: SupervisionAdmission["coverage"],
	findings: SupervisionFinding[],
): SupervisionAdmission {
	const refuse = (message: string) =>
		findings.push({
			code: "TN-HEALTH-PROVENANCE",
			message,
			fix: "Use the protected check and its matching receipt.",
		});
	const missing = (message: string) =>
		findings.push({
			code: "TN-GATE-UNKNOWN",
			message,
			fix: "Run every required unit under protected supervision and retry.",
		});
	const slot = (value: unknown) => (value === undefined ? "report" : value);
	if (
		receipt.schema_version !== 1 ||
		receipt.capability !== "built-in-verifier"
	)
		refuse("The runner receipt has an unverified capability or schema.");
	const bindings: Record<string, unknown> = {
		repository: pinned.repository,
		run_id: pinned.run_id,
		attempt: pinned.attempt,
		check: pinned.check,
		slot: slot(pinned.slot),
		tested_commit: pinned.tested_commit,
		base_commit: pinned.base_commit,
		executable_sha256: pinned.executable_sha256,
		config_sha256: pinned.config_sha256,
		expected_scope_sha256: pinned.expected_scope.digest,
	};
	for (const [key, expected] of Object.entries(bindings)) {
		if ((key === "slot" ? slot(receipt[key]) : receipt[key]) !== expected)
			refuse(`Runner receipt ${key} does not match the pinned check.`);
	}
	if (
		bundleCheck.name !== pinned.check ||
		slot(bundleCheck.slot) !== slot(pinned.slot)
	)
		refuse("The report check or slot does not match the pinned check.");
	const reportDigest = rawDigest(bundleCheck.report_sha256);
	if (!reportDigest || receipt.report_sha256 !== reportDigest)
		refuse("The runner receipt report digest does not match the report bytes.");
	if (!digestPattern.test(pinned.expected_scope.digest))
		refuse("The pinned expected scope digest is invalid.");
	if (
		pinned.expected_edge_digest !== undefined &&
		receipt.edge_digest !== pinned.expected_edge_digest
	)
		refuse("The protected edge digest does not match the expected graph.");
	if (
		pinned.expected_scope.modules.length &&
		(!rawDigest(receipt.edge_digest) ||
			receipt.edge_digest !== rawDigest(receipt.edge_digest))
	)
		missing("The protected edge extraction digest is unavailable.");
	const files = receipt.files;
	if (!Array.isArray(files))
		missing("Protected file observations are unavailable.");
	else {
		const valid = files.every(
			(file) =>
				object(file) &&
				typeof file.path === "string" &&
				rawDigest(file.source_sha256) === file.source_sha256,
		);
		if (
			!valid ||
			!unique(
				files.filter((file) => object(file) && typeof file.path === "string"),
				(file) => file.path as string,
			)
		)
			refuse(
				"Protected files are malformed, duplicated or not canonically ordered.",
			);
		const observed = new Map<string, string>();
		for (const file of files)
			if (
				object(file) &&
				typeof file.path === "string" &&
				typeof file.source_sha256 === "string"
			)
				observed.set(file.path, file.source_sha256);
		for (const file of pinned.expected_scope.files) {
			if (observed.get(file.path) !== file.source_sha256)
				missing(
					`The protected runner did not observe ${file.path} at its pinned source digest.`,
				);
		}
		if (
			observed.size !== pinned.expected_scope.files.length ||
			[...observed.keys()].some(
				(name) =>
					!pinned.expected_scope.files.some((file) => file.path === name),
			)
		)
			refuse("The protected file scope differs from the pinned scope.");
		coverage.analyzed_paths = [...observed.keys()].sort(ascii);
	}
	const modules = receipt.modules;
	if (!Array.isArray(modules))
		missing("Protected module observations are unavailable.");
	else {
		const valid = modules.every(
			(module) =>
				object(module) &&
				typeof module.id === "string" &&
				count(module.files_parsed) &&
				count(module.edge_count),
		);
		if (
			!valid ||
			!unique(
				modules.filter(
					(module) => object(module) && typeof module.id === "string",
				),
				(module) => module.id as string,
			)
		)
			refuse(
				"Protected modules are malformed, duplicated or not canonically ordered.",
			);
		const observed = new Map<string, Record<string, unknown>>();
		for (const module of modules)
			if (object(module) && typeof module.id === "string")
				observed.set(module.id, module);
		for (const module of pinned.expected_scope.modules) {
			const actual = observed.get(module.id);
			if (!actual) {
				missing(`The protected runner did not observe module ${module.id}.`);
				continue;
			}
			const units = module.units;
			if (units !== undefined) {
				const completed = actual.units;
				if (!Array.isArray(completed)) {
					missing(`The protected units for ${module.id} are unavailable.`);
					continue;
				}
				const validUnits = completed.every(
					(unit) =>
						object(unit) &&
						typeof unit.id === "string" &&
						unit.completed === true,
				);
				if (
					!validUnits ||
					!unique(
						completed.filter(
							(unit) => object(unit) && typeof unit.id === "string",
						),
						(unit) => unit.id as string,
					)
				)
					refuse(
						`The protected units for ${module.id} are malformed or not canonically ordered.`,
					);
				const names = completed
					.filter(
						(unit) =>
							object(unit) &&
							unit.completed === true &&
							typeof unit.id === "string",
					)
					.map((unit) => unit.id as string);
				if (
					strings(units) &&
					(names.length !== units.length ||
						units.some((unit) => !names.includes(unit)))
				)
					missing(
						`A required protected unit for ${module.id} did not complete.`,
					);
			}
		}
		if (
			observed.size !== pinned.expected_scope.modules.length ||
			[...observed.keys()].some(
				(name) =>
					!pinned.expected_scope.modules.some((module) => module.id === name),
			)
		)
			refuse("The protected module scope differs from the pinned scope.");
		coverage.analyzed_modules = [...observed.keys()].sort(ascii);
	}
	coverage.complete = findings.length === 0;
	return { coverage, findings };
}
