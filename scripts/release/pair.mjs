import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import path from "node:path";

export const schemaSite = "https://vedprakash-m.github.io/tenet/schemas/";
export const corePackage = "@vedprakash-m/tenet";
export const runnerPackage = "@vedprakash-m/tenet-runner";
export const provenancePredicate = "https://slsa.dev/provenance/v1";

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
			`${command} ${arguments_.join(" ")} failed\n${child.stdout ?? ""}${child.stderr ?? ""}`,
		);
	}
	return child.stdout;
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
			contents: file.contents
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
				`${file.name}\0${createHash("sha256").update(file.contents).digest("hex")}`,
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

async function fetchRegistryVersion(record, fetcher, attempts) {
	const encoded = encodeURIComponent(record.name);
	const url = `https://registry.npmjs.org/${encoded}/${record.version}`;
	for (let attempt = 1; attempt <= attempts; attempt += 1) {
		const response = await fetcher(url, {
			headers: { accept: "application/json" },
			redirect: "error",
			signal: AbortSignal.timeout(30_000),
		});
		if (response.status === 404) {
			if (attempt < attempts) {
				await new Promise((resolve) => setTimeout(resolve, 2_000));
				continue;
			}
			return null;
		}
		if (!response.ok)
			fail(`${record.name}: registry returned HTTP ${response.status}`);
		const published = await response.json();
		if (published) {
			published.tenet_provenance = await fetchProvenance(
				record,
				published,
				fetcher,
			);
		}
		return published;
	}
	return null;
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

async function fetchProvenance(record, published, fetcher) {
	const problems = provenanceMetadataProblems(record, published);
	if (problems.length > 0) return { verified: false, problems };
	try {
		const response = await fetcher(published.dist.attestations.url, {
			headers: { accept: "application/json" },
			redirect: "error",
			signal: AbortSignal.timeout(30_000),
		});
		if (!response.ok) {
			return {
				verified: false,
				problems: [
					`${record.name}@${record.version}: registry provenance returned HTTP ${response.status}`,
				],
			};
		}
		const body = await response.json();
		const entries = Array.isArray(body) ? body : body?.attestations;
		if (!Array.isArray(entries) || entries.length === 0) {
			return {
				verified: false,
				problems: [
					`${record.name}@${record.version}: registry provenance contains no attestations`,
				],
			};
		}
		return { verified: true, problems: [] };
	} catch (error) {
		return {
			verified: false,
			problems: [
				`${record.name}@${record.version}: registry provenance is unavailable: ${error.message}`,
			],
		};
	}
}

export async function registryState(pair, fetcher = fetch, attempts = 1) {
	const state = {};
	for (const record of [pair.core, pair.runner]) {
		state[record.name] = await fetchRegistryVersion(record, fetcher, attempts);
	}
	return state;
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
