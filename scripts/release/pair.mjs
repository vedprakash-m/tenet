import { spawnSync } from "node:child_process";
import { X509Certificate, createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
	access,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rm,
	writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const schemaSite = "https://vedprakash-m.github.io/tenet/schemas/";
export const corePackage = "@vedprakash-m/tenet";
export const runnerPackage = "@vedprakash-m/tenet-runner";
export const provenancePredicate = "https://slsa.dev/provenance/v1";
export const releaseNpmVersion = "11.19.1";
const inTotoStatement = "https://in-toto.io/Statement/v1";
const inTotoPayload = "application/vnd.in-toto+json";
const githubBuildType =
	"https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1";
const githubHostedBuilder = "https://github.com/actions/runner/github-hosted";
const releaseRepository = "https://github.com/vedprakash-m/tenet";
const releaseWorkflow = ".github/workflows/release.yml";

export function fail(message) {
	throw new Error(message);
}

export function npmCli() {
	const candidates = [
		process.env.npm_execpath,
		path.join(
			path.dirname(process.execPath),
			"node_modules/npm/bin/npm-cli.js",
		),
		path.resolve(
			path.dirname(process.execPath),
			"../lib/node_modules/npm/bin/npm-cli.js",
		),
	];
	const selected = candidates.find(
		(candidate) => candidate && existsSync(candidate),
	);
	if (!selected) fail("Could not locate npm-cli.js");
	return selected;
}

/** npm lists every packed file as a notice, which pushed its real reason past the end of the release log. */
export function withoutNotices(output) {
	return output
		.split(/\r?\n/)
		.filter((line) => !/^npm notice\b/.test(line))
		.join("\n");
}

export function run(command, arguments_, options = {}) {
	const child = spawnSync(command, arguments_, {
		cwd: options.cwd,
		encoding: "utf8",
		env: options.env ?? process.env,
		shell: false,
		timeout: options.timeout ?? 600_000,
		windowsHide: true,
	});
	if (child.error) throw child.error;
	if (child.status !== 0) {
		fail(
			`${command} ${arguments_.join(" ")} failed\n${withoutNotices(`${child.stdout ?? ""}${child.stderr ?? ""}`)}`,
		);
	}
	return child.stdout;
}

export function assertReleaseNpm() {
	const actual = run(process.execPath, [npmCli(), "--version"]).trim();
	if (actual !== releaseNpmVersion) {
		fail(`Release tooling requires npm ${releaseNpmVersion}, found ${actual}`);
	}
}

export function packageRecord(role, packed) {
	return {
		role,
		name: packed.name,
		version: packed.version,
		filename: packed.filename,
		integrity: packed.integrity,
		kit_sha256: packed.kit_sha256,
		files: packed.files.map(({ path: file }) => file),
		license: packed.license,
		dependencies: packed.dependencies ?? {},
		manifestFiles: packed.manifestFiles ?? [],
	};
}

export async function kitDigest(root) {
	const files = [];
	async function visit(directory, relative = "") {
		for (const entry of await readdir(directory, { withFileTypes: true })) {
			const name = relative ? `${relative}/${entry.name}` : entry.name;
			const item = path.join(directory, entry.name);
			if (entry.isDirectory()) await visit(item, name);
			else if (entry.isFile())
				files.push({ name, contents: await readFile(item) });
			else fail(`Kit contains an unsupported file at ${name}`);
		}
	}
	await visit(root);
	const lines = files
		.map((file) => ({
			name: file.name.replaceAll("\\", "/"),
			normalized: file.contents
				.toString("utf8")
				.replaceAll("\r\n", "\n")
				.replaceAll("\r", "\n"),
		}))
		.sort((left, right) =>
			Buffer.compare(
				Buffer.from(left.name, "utf8"),
				Buffer.from(right.name, "utf8"),
			),
		)
		.map(
			(file) =>
				`${file.name}\0${createHash("sha256").update(file.normalized).digest("hex")}`,
		);
	return createHash("sha256").update(lines.join("\n")).digest("hex");
}

async function packedKitDigest(directory, filename) {
	const temporary = await mkdtemp(path.join(directory, ".tenet-pack-"));
	try {
		run("tar", ["-xzf", filename, "-C", path.basename(temporary)], {
			cwd: directory,
		});
		return await kitDigest(path.join(temporary, "package", "kit"));
	} finally {
		await rm(temporary, {
			recursive: true,
			force: true,
			maxRetries: 10,
			retryDelay: 100,
		});
	}
}

export async function packWorkspace(role, packageDirectory, destination) {
	const absoluteDirectory = await realpath(packageDirectory);
	const manifest = JSON.parse(
		await readFile(path.join(absoluteDirectory, "package.json"), "utf8"),
	);
	await mkdir(destination, { recursive: true });
	const output = run(
		process.execPath,
		[
			npmCli(),
			"pack",
			"--json",
			"--ignore-scripts",
			"--pack-destination",
			destination,
			".",
		],
		{ cwd: absoluteDirectory },
	);
	const records = JSON.parse(output);
	if (records.length !== 1)
		fail(`${role}: npm pack returned ${records.length} records`);
	const record = records[0];
	if (role === "core") {
		await writeFile(
			path.join(destination, "pack.json"),
			output.endsWith("\n") ? output : `${output}\n`,
		);
	}
	record.license = manifest.license;
	record.dependencies = manifest.dependencies ?? {};
	record.manifestFiles = manifest.files ?? [];
	if (role === "core") {
		record.kit_sha256 = await packedKitDigest(destination, record.filename);
	}
	const bytes = await readFile(path.join(destination, record.filename));
	return {
		...packageRecord(role, record),
		sha256: createHash("sha256").update(bytes).digest("hex"),
	};
}

function expectedPackageFiles(record) {
	const implicit = new Set([
		"LICENSE",
		"LICENSE.md",
		"README.md",
		"package.json",
	]);
	const configured = record.manifestFiles ?? [];
	return (record.files ?? []).filter((file) => {
		if (implicit.has(file)) return false;
		return !configured.some(
			(entry) => file === entry || file.startsWith(`${entry}/`),
		);
	});
}

function missingPackageFiles(record) {
	return (record.manifestFiles ?? []).filter(
		(entry) =>
			!(record.files ?? []).some(
				(file) => file === entry || file.startsWith(`${entry}/`),
			),
	);
}

function identityProblems(pair) {
	const problems = [];
	for (const [role, expected] of [
		["core", corePackage],
		["runner", runnerPackage],
	]) {
		const record = pair?.[role];
		if (!record) {
			problems.push(`Missing ${role} package record`);
		} else if (record.name !== expected) {
			problems.push(
				`${role} package must be ${expected}, found ${record.name}`,
			);
		}
	}
	return problems;
}

function dependencyProblems(core, runner) {
	const problems = [];
	if (core && runner) {
		if (core.version !== runner.version) {
			problems.push(
				`Core ${core.version} and runner ${runner.version} versions differ`,
			);
		}
		const dependencies = runner.dependencies ?? {};
		if (
			Object.keys(dependencies).length !== 1 ||
			dependencies[corePackage] !== core.version
		) {
			problems.push(
				`Runner must depend only on ${corePackage}@${core.version}`,
			);
		}
	}
	return problems;
}

function forbiddenFileProblems(record) {
	const problems = [];
	for (const forbidden of [
		"pkg/evals/",
		"test/",
		"src/",
		".github/",
		"runner/",
	]) {
		if ((record.files ?? []).some((file) => file.startsWith(forbidden))) {
			problems.push(`${record.role} packed artifact contains ${forbidden}`);
		}
	}
	return problems;
}

function recordProblems(record) {
	const problems = [];
	if (record) {
		if (record.license !== "Apache-2.0") {
			problems.push(`${record.role} package license must be Apache-2.0`);
		}
		if (!(record.files ?? []).includes("LICENSE")) {
			problems.push(`${record.role} packed artifact is missing LICENSE`);
		}
		const unexpected = expectedPackageFiles(record);
		if (unexpected.length > 0) {
			problems.push(
				`${record.role} packed files are outside its manifest: ${unexpected.join(", ")}`,
			);
		}
		const missing = missingPackageFiles(record);
		if (missing.length > 0) {
			problems.push(
				`${record.role} packed artifact is missing configured files: ${missing.join(", ")}`,
			);
		}
		if (
			record.role === "core" &&
			(typeof record.kit_sha256 !== "string" ||
				!/^[0-9a-f]{64}$/.test(record.kit_sha256))
		) {
			problems.push("core package record is missing a valid kit_sha256");
		}
		problems.push(...forbiddenFileProblems(record));
	}
	return problems;
}

export function pairProblems(pair) {
	const records = [pair?.core, pair?.runner];
	return [
		...identityProblems(pair),
		...dependencyProblems(pair?.core, pair?.runner),
		...records.flatMap(recordProblems),
	];
}

export function assertPair(pair) {
	const problems = pairProblems(pair);
	if (problems.length > 0)
		fail(`Invalid release pair:\n- ${problems.join("\n- ")}`);
}

export async function writePair(destination, core, runner) {
	const pair = { schema_version: 1, core, runner };
	assertPair(pair);
	await writeFile(
		path.join(destination, "pair.json"),
		`${JSON.stringify(pair, null, 2)}\n`,
	);
	const sums = [core, runner]
		.map((record) => `${record.sha256}  ./${record.filename}`)
		.join("\n");
	await writeFile(path.join(destination, "SHA256SUMS"), `${sums}\n`);
	return pair;
}

export async function readPair(directory) {
	const pair = JSON.parse(
		await readFile(path.join(directory, "pair.json"), "utf8"),
	);
	assertPair(pair);
	return pair;
}

export function expectedTarballIntegrity(bytes) {
	return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

export async function verifyTarballs(directory, pair) {
	for (const record of [pair.core, pair.runner]) {
		const bytes = await readFile(path.join(directory, record.filename));
		const integrity = expectedTarballIntegrity(bytes);
		if (integrity !== record.integrity) {
			fail(
				`${record.role}: tarball integrity ${integrity} differs from pair record ${record.integrity}`,
			);
		}
	}
}

export function verifyStarter(pair, lock) {
	const problems = [];
	if (lock.package !== pair.core.name) {
		problems.push(
			`Starter package ${lock.package} does not match ${pair.core.name}`,
		);
	}
	if (lock.version !== pair.core.version) {
		problems.push(
			`Starter version ${lock.version} does not match ${pair.core.version}`,
		);
	}
	if (lock.integrity !== pair.core.integrity) {
		problems.push(
			"Starter package integrity does not match the tested tarball",
		);
	}
	if (lock.kit_sha256 !== pair.core.kit_sha256) {
		problems.push("Starter kit_sha256 does not match the tested core package");
	}
	return problems;
}

export function assertStarter(pair, lock) {
	const problems = verifyStarter(pair, lock);
	if (problems.length > 0)
		fail(`Stale starter pin:\n- ${problems.join("\n- ")}`);
}

export async function readSchemas(root) {
	const directory = path.join(root, "kit", "schemas");
	const schemas = [];
	async function visit(current, relative = "") {
		for (const entry of await readdir(current, { withFileTypes: true })) {
			const item = path.join(current, entry.name);
			const name = relative ? `${relative}/${entry.name}` : entry.name;
			if (entry.isDirectory()) await visit(item, name);
			else if (entry.name.endsWith(".json")) {
				const value = JSON.parse(await readFile(item, "utf8"));
				schemas.push({ path: name, id: value.$id, value });
			}
		}
	}
	await visit(directory);
	return schemas;
}

export function schemaIdProblems(schemas) {
	const problems = [];
	const prefix = schemaSite;
	for (const schema of schemas) {
		if (typeof schema.id !== "string") {
			problems.push(`${schema.path}: missing $id`);
		} else if (
			!schema.id.startsWith(prefix) ||
			!schema.id.endsWith(`/${schema.path}`)
		) {
			problems.push(
				`${schema.path}: $id ${schema.id} is not on the stable schema site for that file`,
			);
		}
	}
	return problems;
}

export async function verifyPublishedSchemas(
	schemas,
	fetcher = fetch,
	limit = schemas.length,
) {
	const problems = schemaIdProblems(schemas);
	const selected = schemas.slice(0, limit);
	for (const schema of selected) {
		try {
			const response = await fetcher(schema.id, {
				redirect: "error",
				signal: AbortSignal.timeout(30_000),
			});
			if (!response.ok) {
				problems.push(`${schema.id}: HTTP ${response.status}`);
				continue;
			}
			const published = await response.json();
			if (published.$id !== schema.id) {
				problems.push(
					`${schema.id}: published $id is ${String(published.$id)}`,
				);
			}
		} catch (error) {
			problems.push(`${schema.id}: ${error.message}`);
		}
	}
	return problems;
}

async function fetchRegistryVersion(
	record,
	fetcher,
	verifier = npmProvenanceVerifier,
	timeoutMs,
) {
	const encoded = encodeURIComponent(record.name);
	const url = `https://registry.npmjs.org/${encoded}/${record.version}`;
	const response = await fetcher(url, {
		headers: { accept: "application/json" },
		redirect: "error",
		signal: AbortSignal.timeout(Math.max(1, Math.min(30_000, timeoutMs ?? 30_000))),
	});
	if (response.status === 404) return null;
	if (!response.ok)
		fail(`${record.name}: registry returned HTTP ${response.status}`);
	const published = await response.json();
	if (published) {
		published.tenet_provenance = await fetchProvenance(
			record,
			published,
			verifier,
			timeoutMs,
		);
	}
	return published;
}

function provenanceMetadataProblems(record, published) {
	const problems = [];
	const attestations = published?.dist?.attestations;
	const provenance = attestations?.provenance;
	if (
		!provenance ||
		typeof provenance !== "object" ||
		provenance.predicateType !== provenancePredicate
	) {
		problems.push(
			`${record.name}@${record.version}: registry provenance predicate is missing or invalid`,
		);
	}
	try {
		const url = new URL(attestations?.url);
		if (url.protocol !== "https:" || url.hostname !== "registry.npmjs.org") {
			problems.push(
				`${record.name}@${record.version}: registry provenance URL is not verifiable`,
			);
		}
	} catch {
		problems.push(
			`${record.name}@${record.version}: registry provenance URL is missing or invalid`,
		);
	}
	return problems;
}

function provenanceMetadataPending(published) {
	const attestations = published?.dist?.attestations;
	if (attestations === undefined || attestations === null) return true;
	if (typeof attestations !== "object" || Array.isArray(attestations)) return false;
	const provenance = attestations.provenance;
	if (provenance !== undefined && provenance !== null &&
		(typeof provenance !== "object" || Array.isArray(provenance))) return false;
	if (provenance?.predicateType && provenance.predicateType !== provenancePredicate) return false;
	if (attestations.url) {
		try {
			const url = new URL(attestations.url);
			if (url.protocol !== "https:" || url.hostname !== "registry.npmjs.org") return false;
		} catch {
			return false;
		}
	}
	return !provenance?.predicateType || !attestations.url;
}

function npmPackagePurl(record) {
	const packageName = record.name
		.split("/")
		.map((part) => encodeURIComponent(part))
		.join("/");
	return `pkg:npm/${packageName}@${encodeURIComponent(record.version)}`;
}

function integritySha512(record) {
	const prefix = "sha512-";
	if (typeof record.integrity !== "string" || !record.integrity.startsWith(prefix))
		fail(
			`${record.name}@${record.version}: tested integrity is not a SHA-512 SRI value`,
		);
	const encoded = record.integrity.slice(prefix.length);
	const digest = Buffer.from(encoded, "base64");
	if (
		digest.length !== 64 ||
		digest.toString("base64").replace(/=+$/, "") !== encoded.replace(/=+$/, "")
	) {
		fail(
			`${record.name}@${record.version}: tested integrity is not a valid SHA-512 SRI value`,
		);
	}
	return digest.toString("hex");
}

function packageLockLocation(record) {
	return `node_modules/${record.name}`;
}

export function packageLockProvenanceProblems(record, lock) {
	const problems = [];
	const location = packageLockLocation(record);
	const installed = lock?.packages?.[location];
	const directVersion = lock?.packages?.[""]?.dependencies?.[record.name];
	if (directVersion !== record.version) {
		problems.push(
			`${record.name}@${record.version}: installed consumer did not pin the exact direct dependency`,
		);
	}
	if (installed?.version !== record.version) {
		problems.push(
			`${record.name}@${record.version}: installed lock version does not match the tested package`,
		);
	}
	if (installed?.integrity !== record.integrity) {
		problems.push(
			`${record.name}@${record.version}: installed lock integrity does not match the tested tarball`,
		);
	}
	return problems;
}

export async function npmProvenanceVerifier(record, timeoutMs) {
	assertReleaseNpm();
	const consumer = await mkdtemp(
		path.join(os.tmpdir(), "tenet-provenance-consumer-"),
	);
	const deadline = timeoutMs === undefined ? undefined : Date.now() + timeoutMs;
	const remaining = () => deadline === undefined ? undefined : Math.max(1, deadline - Date.now());
	try {
		await writeFile(
			path.join(consumer, "package.json"),
			`${JSON.stringify({ name: "tenet-provenance-consumer", private: true }, null, 2)}\n`,
		);
		const packageSpec = `${record.name}@${record.version}`;
		const registry = "https://registry.npmjs.org";
		run(
			process.execPath,
			[
				npmCli(),
				"install",
				packageSpec,
				"--ignore-scripts",
				"--save-exact",
				"--package-lock=true",
				"--no-audit",
				"--no-fund",
				`--registry=${registry}`,
			],
			{ cwd: consumer, ...(remaining() === undefined ? {} : { timeout: remaining() }) },
		);
		const lock = JSON.parse(
			await readFile(path.join(consumer, "package-lock.json"), "utf8"),
		);
		const lockProblems = packageLockProvenanceProblems(record, lock);
		if (lockProblems.length > 0) fail(lockProblems.join("\n"));
		const output = run(
			process.execPath,
			[
				npmCli(),
				"audit",
				"signatures",
				"--json",
				"--include-attestations",
				`--registry=${registry}`,
			],
			{ cwd: consumer, ...(remaining() === undefined ? {} : { timeout: remaining() }) },
		);
		return JSON.parse(output);
	} finally {
		await rm(consumer, {
			recursive: true,
			force: true,
			maxRetries: 10,
			retryDelay: 100,
		});
	}
}

function decodeBase64(value) {
	if (typeof value !== "string" || value.length === 0) fail("Missing base64 data");
	const bytes = Buffer.from(value, "base64");
	if (
		bytes.length === 0 ||
		bytes.toString("base64").replace(/=+$/, "") !== value.replace(/=+$/, "")
	) {
		fail("Malformed base64 data");
	}
	return bytes;
}

function releaseWorkflowSan(record) {
	return `${releaseRepository}/${releaseWorkflow}@refs/tags/v${record.version}`;
}

function npmAuditReportProblems(label, report) {
	const problems = [];
	if (!report || typeof report !== "object" || Array.isArray(report)) {
		return [`${label}: npm provenance verifier returned malformed JSON`];
	}
	if (!Array.isArray(report.invalid) || !Array.isArray(report.missing)) {
		problems.push(
			`${label}: npm provenance verifier report is missing invalid or missing arrays`,
		);
	} else {
		if (report.invalid.length > 0)
			problems.push(
				`${label}: npm provenance verifier reported invalid package records`,
			);
		if (report.missing.length > 0)
			problems.push(
				`${label}: npm provenance verifier reported missing package signatures`,
			);
	}
	if (!Array.isArray(report.verified) || report.verified.length === 0) {
		problems.push(
			`${label}: npm provenance verifier returned no verified package records`,
		);
	}
	return problems;
}

function matchingDirectAuditRecord(record, report) {
	const direct = report.verified.filter(
		(candidate) =>
			candidate?.name === record.name &&
			candidate?.version === record.version &&
			candidate?.location === packageLockLocation(record),
	);
	return direct.length === 1 ? direct[0] : null;
}

function directAuditRecordProblems(record, verified) {
	const label = `${record.name}@${record.version}`;
	const problems = [];
	if (
		verified.attestations?.provenance?.predicateType !== provenancePredicate
	) {
		problems.push(
			`${label}: verified registry metadata does not advertise the SLSA v1 predicate`,
		);
	}
	return problems;
}

function matchingSlsaBundle(verified) {
	const matching = Array.isArray(verified.attestationBundles)
		? verified.attestationBundles.filter(
				(candidate) => candidate?.predicateType === provenancePredicate,
			)
		: [];
	return matching.length === 1 ? matching[0]?.bundle : null;
}

function certificateProblems(record, bundle) {
	const label = `${record.name}@${record.version}`;
	const material = bundle?.verificationMaterial;
	const rawBytes =
		material?.certificate?.rawBytes ??
		material?.x509CertificateChain?.certificates?.[0]?.rawBytes;
	if (typeof rawBytes !== "string" || rawBytes.length === 0) {
		return [`${label}: SLSA v1 attestation is missing its Fulcio certificate`];
	}
	try {
		const certificate = new X509Certificate(decodeBase64(rawBytes));
		const expectedSan = `URI:${releaseWorkflowSan(record)}`;
		if (certificate.subjectAltName !== expectedSan) {
			return [
				`${label}: Fulcio certificate workflow SAN must be ${releaseWorkflowSan(record)}`,
			];
		}
	} catch (error) {
		return [
			`${label}: SLSA v1 attestation Fulcio certificate is malformed: ${error.message}`,
		];
	}
	return [];
}

function dsseEnvelopeProblems(record, envelope) {
	const label = `${record.name}@${record.version}`;
	const problems = [];
	if (envelope.payloadType !== inTotoPayload) {
		problems.push(`${label}: DSSE payload type must be ${inTotoPayload}`);
	}
	if (
		!Array.isArray(envelope.signatures) ||
		envelope.signatures.length !== 1 ||
		typeof envelope.signatures[0]?.sig !== "string" ||
		envelope.signatures[0].sig.trim().length === 0
	) {
		problems.push(
			`${label}: DSSE envelope must contain exactly one nonempty signature`,
		);
	}
	return problems;
}

function parseInTotoStatement(label, envelope) {
	try {
		return {
			statement: JSON.parse(decodeBase64(envelope.payload).toString("utf8")),
			problems: [],
		};
	} catch (error) {
		return {
			statement: null,
			problems: [
				`${label}: SLSA v1 DSSE payload is not a valid in-toto JSON statement: ${error.message}`,
			],
		};
	}
}

function subjectProblems(record, statement) {
	const label = `${record.name}@${record.version}`;
	if (statement?._type !== inTotoStatement) {
		return [`${label}: in-toto statement type must be ${inTotoStatement}`];
	}
	const problems = [];
	if (statement?.predicateType !== provenancePredicate) {
		problems.push(
			`${label}: in-toto predicate type must be ${provenancePredicate}`,
		);
	}
	if (!Array.isArray(statement?.subject) || statement.subject.length !== 1) {
		problems.push(`${label}: in-toto statement must contain exactly one subject`);
		return problems;
	}
	const subject = statement.subject[0];
	if (subject?.name !== npmPackagePurl(record)) {
		problems.push(
			`${label}: in-toto subject must be the tested npm PURL ${npmPackagePurl(record)}`,
		);
	}
	try {
		if (subject?.digest?.sha512 !== integritySha512(record)) {
			problems.push(
				`${label}: in-toto subject SHA-512 digest does not match the tested integrity`,
			);
		}
	} catch (error) {
		problems.push(error.message);
	}
	return problems;
}

function predicateProblems(record, statement) {
	const label = `${record.name}@${record.version}`;
	const problems = [];
	const predicate = statement?.predicate;
	const buildDefinition = predicate?.buildDefinition;
	const workflow = buildDefinition?.externalParameters?.workflow;
	const runDetails = predicate?.runDetails;
	if (
		!predicate ||
		typeof predicate !== "object" ||
		!buildDefinition ||
		typeof buildDefinition !== "object" ||
		!buildDefinition.externalParameters ||
		typeof buildDefinition.externalParameters !== "object" ||
		!buildDefinition.internalParameters ||
		typeof buildDefinition.internalParameters !== "object" ||
		!Array.isArray(buildDefinition.resolvedDependencies) ||
		!runDetails ||
		typeof runDetails !== "object"
	) {
		problems.push(`${label}: SLSA v1 predicate is malformed`);
	}
	if (buildDefinition?.buildType !== githubBuildType) {
		problems.push(`${label}: SLSA build must use the GitHub workflow build type`);
	}
	if (workflow?.repository !== releaseRepository) {
		problems.push(`${label}: SLSA workflow repository must be ${releaseRepository}`);
	}
	if (workflow?.path !== releaseWorkflow) {
		problems.push(`${label}: SLSA workflow path must be ${releaseWorkflow}`);
	}
	const expectedRef = `refs/tags/v${record.version}`;
	if (workflow?.ref !== expectedRef) {
		problems.push(`${label}: SLSA workflow ref must be ${expectedRef}`);
	}
	if (runDetails?.builder?.id !== githubHostedBuilder) {
		problems.push(
			`${label}: SLSA builder must be the GitHub hosted runner`,
		);
	}
	return problems;
}

export function provenanceAuditProblems(record, report) {
	const label = `${record.name}@${record.version}`;
	const reportProblems = npmAuditReportProblems(label, report);
	if (!Array.isArray(report?.verified) || report.verified.length === 0) {
		return reportProblems;
	}
	const verified = matchingDirectAuditRecord(record, report);
	if (!verified) {
		return [
			...reportProblems,
			`${label}: npm provenance verifier did not return exactly one matching direct package record`,
		];
	}
	const bundle = matchingSlsaBundle(verified);
	const problems = [...reportProblems, ...directAuditRecordProblems(record, verified)];
	if (!bundle) {
		return [
			...problems,
			`${label}: verified package record must contain exactly one SLSA v1 attestation bundle`,
		];
	}
	const envelope = bundle.dsseEnvelope;
	if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
		return [
			...problems,
			`${label}: SLSA v1 attestation is missing its DSSE envelope`,
		];
	}
	problems.push(
		...certificateProblems(record, bundle),
		...dsseEnvelopeProblems(record, envelope),
	);
	const parsed = parseInTotoStatement(label, envelope);
	if (!parsed.statement) return [...problems, ...parsed.problems];
	return [
		...problems,
		...subjectProblems(record, parsed.statement),
		...predicateProblems(record, parsed.statement),
	];
}

function provenanceAuditPending(record, report) {
	if (!report || typeof report !== "object" || Array.isArray(report)) return true;
	if (Array.isArray(report.invalid) && report.invalid.length > 0) return false;
	if (!Array.isArray(report.verified) || report.verified.length === 0) return true;
	const verified = matchingDirectAuditRecord(record, report);
	if (!verified) return false;
	const provenance = verified.attestations?.provenance;
	if (!provenance) return true;
	if (provenance.predicateType && provenance.predicateType !== provenancePredicate) return false;
	const bundles = verified.attestationBundles;
	if (!Array.isArray(bundles) || bundles.length === 0) return true;
	const matching = bundles.filter((entry) => entry?.predicateType === provenancePredicate);
	if (matching.length !== 1) return false;
	const bundle = matching[0]?.bundle;
	if (!bundle) return true;
	if (typeof bundle !== "object" || Array.isArray(bundle)) return false;
	if (!bundle.dsseEnvelope) return true;
	const material = bundle.verificationMaterial;
	const certificate = material?.certificate?.rawBytes ?? material?.x509CertificateChain?.certificates?.[0]?.rawBytes;
	if (!certificate) return true;
	return false;
}

function verifierErrorPending(error) {
	const message = String(error?.message ?? error);
	return !/wrong|mismatch|differs|invalid (?:signature|certificate|envelope|predicate|subject|workflow|repository|builder|package)|malformed|does not match|must be|not exactly one matching direct/i.test(message);
}

export async function fetchProvenance(
	record,
	published,
	verifier = npmProvenanceVerifier,
	timeoutMs,
) {
	const problems = provenanceMetadataProblems(record, published);
	if (problems.length > 0) return {
		verified: false,
		problems,
		...(provenanceMetadataPending(published) ? { pending: true } : {}),
	};
	try {
		const report = await verifier(record, timeoutMs);
		const auditProblems = provenanceAuditProblems(record, report);
		return {
			verified: auditProblems.length === 0,
			problems: auditProblems,
			...(auditProblems.length > 0 && provenanceAuditPending(record, report) ? { pending: true } : {}),
		};
	} catch (error) {
		return {
			verified: false,
			problems: [
				`${record.name}@${record.version}: npm provenance verification failed: ${error.message}`,
			],
			...(verifierErrorPending(error) ? { pending: true } : {}),
		};
	}
}

export const publicationWait = { intervalMs: 20_000, maxWaitMs: 480_000 };

export async function registryState(
	pair,
	fetcher = fetch,
	options = 1,
	verifier = npmProvenanceVerifier,
) {
	const settings = typeof options === "number"
		? { intervalMs: 2_000, maxWaitMs: (options - 1) * 2_000 }
		: options;
	const interval = settings.intervalMs ?? 2_000;
	const maximum = settings.maxWaitMs ?? 0;
	const clock = settings.clock ?? {
		now: () => Date.now(),
		sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
	};
	const started = clock.now();
	const state = {};
	let attempt = 0;
	while (true) {
		attempt += 1;
		try {
			for (const record of [pair.core, pair.runner]) {
				if (state[record.name]?.tenet_provenance?.verified === true) continue;
				const remaining = maximum > 0 ? Math.max(1, maximum - (clock.now() - started)) : undefined;
				state[record.name] = await fetchRegistryVersion(record, fetcher, verifier, remaining);
			}
		} catch (error) {
			settings.log?.({ attempt, elapsed: clock.now() - started, status: "error" });
			throw error;
		}
		const plan = publicationPlan(pair, state);
		const elapsed = clock.now() - started;
		const hard = [pair.core, pair.runner].some((record) => {
			const published = state[record.name];
			return published && (published.version !== record.version || published.dist?.integrity !== record.integrity ||
				published.tenet_provenance?.verified !== true && published.tenet_provenance?.pending !== true);
		});
		const pending = [pair.core, pair.runner].some((record) => state[record.name]?.tenet_provenance?.pending === true);
		settings.log?.({ attempt, elapsed, status: pending && !hard ? "pending-provenance" : plan.status });
		if (plan.status === "ready" || hard || elapsed >= maximum) return state;
		await clock.sleep(Math.min(interval, maximum - elapsed));
	}
}

export function publicationPlan(pair, state) {
	const actions = [];
	const errors = [];
	for (const record of [pair.core, pair.runner]) {
		const published = state[record.name];
		if (!published) {
			actions.push({ role: record.role, action: "publish", name: record.name });
		} else if (
			published.version !== record.version ||
			published.dist?.integrity !== record.integrity
		) {
			actions.push({ role: record.role, action: "block", name: record.name });
			errors.push(
				`${record.name}@${record.version}: registry version or integrity differs from the tested tarball`,
			);
		} else {
			const problems = provenanceMetadataProblems(record, published);
			if (published.tenet_provenance?.verified !== true) {
				problems.push(
					...(published.tenet_provenance?.problems ?? [
						`${record.name}@${record.version}: registry provenance verification is missing`,
					]),
				);
			}
			if (problems.length > 0) {
				actions.push({ role: record.role, action: "block", name: record.name });
				errors.push(...problems);
			} else {
				actions.push({ role: record.role, action: "reuse", name: record.name });
			}
		}
	}
	const publish = actions.filter(({ action }) => action === "publish").length;
	const reuse = actions.filter(({ action }) => action === "reuse").length;
	const status = errors.length
		? "blocked"
		: publish === 0
			? "ready"
			: reuse === 0
				? "unpublished"
				: "partial";
	return { status, actions, errors };
}

export async function verifiedPublicationPlan(
	directory,
	role,
	stateLoader = registryState,
) {
	const pair = await readPair(directory);
	await verifyTarballs(directory, pair);
	const plan = publicationPlan(pair, await stateLoader(pair));
	const action = plan.actions.find((candidate) => candidate.role === role);
	if (!action) fail(`Missing ${role} publication action`);
	return { pair, plan, action };
}

export function publicationTag(version, requested) {
	if (requested !== undefined) return requested;
	return version.includes("-") ? "next" : "latest";
}

export async function extractPackage(directory, record) {
	const target = path.join(directory, `${record.role}-extract`);
	await mkdir(target, { recursive: true });
	run("tar", ["-xzf", record.filename, "-C", path.basename(target)], {
		cwd: directory,
	});
	const packageRoot = path.join(target, "package");
	await access(path.join(packageRoot, "package.json"));
	return packageRoot;
}
