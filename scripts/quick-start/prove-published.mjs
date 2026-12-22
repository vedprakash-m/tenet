import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const docs = path.join(root, "docs", "quick-start");
const registry = "https://registry.npmjs.org";
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const pendingStages = [
	"agent-drafting (requires a qualifying agent host)",
	"human-blessing (requires a person to review and bless)",
	"careful-change (requires a qualifying host and approval gates)",
];

export function reportPending(log = console.log) {
	for (const stage of pendingStages) log(`PENDING ${stage}`);
}

export function validateVersion(value) {
	if (typeof value !== "string" || !versionPattern.test(value)) throw new Error(`Expected an exact npm version, got ${JSON.stringify(value)}`);
	return value;
}

export function npmExecutable() {
	const candidates = [
		process.env.npm_execpath,
		path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"),
		path.resolve(path.dirname(process.execPath), "../lib/node_modules/npm/bin/npm-cli.js"),
	];
	const filename = candidates.find((item) => item && existsSync(item));
	if (!filename) throw new Error("npm-cli.js was not found");
	return filename;
}

export function documentedCommands(text, journey) {
	const lines = [];
	if (journey === "new-project") {
		const match = /<!-- tenet-quick-start:new-project -->\s*~~~sh\r?\n([\s\S]*?)\r?\n~~~\s*<!-- \/tenet-quick-start:new-project -->/.exec(text);
		if (!match) throw new Error("new-project: documented command block is missing");
		lines.push(...match[1].split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
	} else if (journey === "existing-repository") {
		for (const match of text.matchAll(/```sh\r?\n([\s\S]*?)\r?\n```/g)) {
			lines.push(...match[1].split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
		}
	} else throw new Error(`Unknown journey: ${journey}`);
	const required = journey === "new-project"
		? ["git init -b main", "npm install --global ./vedprakash-m-tenet-<version>.tgz", "tenet init", "git add -A", 'git commit -m "Start project"', "tenet check"]
		: ["npm install --global ./vedprakash-m-tenet-<version>.tgz", "tenet --version", "tenet init", "git add -A", 'git commit -m "Set up Tenet"', "tenet onboard --inventory-only", "tenet check", "tenet board"];
	const actual = lines.filter((line) => required.includes(line));
	if (actual.join("\n") !== required.join("\n")) throw new Error(`${journey}: documented commands changed or are missing: ${actual.join(" | ")}`);
	return lines;
}

function invoke(command, args, cwd, env = process.env, input, expectedStatus = 0) {
	const result = spawnSync(command, args, { cwd, env, input, encoding: "utf8", shell: false, windowsHide: true, timeout: 300_000 });
	if (result.error) throw new Error(`${command} failed: ${result.error.message}`);
	const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
	if (result.status !== expectedStatus) throw new Error(`${command} ${args.join(" ")} failed (exit ${result.status}, expected ${expectedStatus}):\n${output}`);
	return output;
}

function cliPath(prefix, name) {
	return path.join(prefix, ...(process.platform === "win32" ? [] : ["lib"]), "node_modules", "@vedprakash-m", name, "dist", "cli.js");
}

export function assertInstalledVersion(actual, expected, name) {
	if (actual !== expected) throw new Error(`${name}: installed version ${JSON.stringify(actual)} does not match requested ${expected}`);
}

export function assertOutput(command, output, journey = "new-project") {
	if (command === "tenet check") {
		if (journey === "new-project" && !/^Check: 0 errors · 0 warnings · 0 advises\s*$/mu.test(output)) {
			throw new Error(`${command}: documented zero-finding output changed:\n${output}`);
		}
		if (journey === "existing-repository") {
			const diagnostic = "The configured specifications have not been drafted. at tenet/intent.md";
			const code = "why: TN-ONBOARD-REQUIRED";
			const fix = "→ Run `tenet onboard` to draft the configured specifications.";
			const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
			if (lines.length !== 3 || lines[0] !== diagnostic || lines[1] !== code || lines[2] !== fix) {
				throw new Error(`${command}: expected exactly one TN-ONBOARD-REQUIRED finding before drafting:\n${output}`);
			}
		}
	}
	if (command === "tenet onboard --inventory-only" && !/Drafting assignment: \.tenet\/onboard\/assignment\.json/m.test(output)) {
		throw new Error(`${command}: documented inventory assignment output changed:\n${output}`);
	}
	if (command === "tenet board" && !/No specifications found · run tenet onboard|main|branch|revision|work/i.test(output)) {
		throw new Error(`${command}: documented board output changed:\n${output}`);
	}
}

async function mustExist(repository, relative) {
	try { await access(path.join(repository, ...relative.split("/"))); }
	catch { throw new Error(`Documented file is missing: ${relative}`); }
}

async function environment(prefix) {
	const key = Object.keys(process.env).find((item) => item.toLowerCase() === "path") ?? "PATH";
	const globalBin = process.platform === "win32" ? prefix : path.join(prefix, "bin");
	return {
		...process.env,
		[key]: `${globalBin}${path.delimiter}${process.env[key] ?? ""}`,
		GIT_AUTHOR_NAME: "Tenet Published Proof", GIT_AUTHOR_EMAIL: "published-proof@example.invalid",
		GIT_COMMITTER_NAME: "Tenet Published Proof", GIT_COMMITTER_EMAIL: "published-proof@example.invalid",
		npm_config_registry: registry, npm_config_audit: "false", npm_config_fund: "false",
	};
}

function cleanPackageEnvironment(env) {
	const copy = { ...env };
	for (const key of Object.keys(copy)) {
		if (key.toUpperCase() === "TENET_INSTALL_INTEGRITY" || key.toUpperCase().startsWith("TENET_TEST_")) delete copy[key];
	}
	return copy;
}

export async function installPublished(version, prefix, npm = npmExecutable(), invoke = invokeCommand) {
	validateVersion(version);
	await mkdir(prefix, { recursive: true });
	const args = [npm, "install", "--global", "--prefix", prefix, "--registry", registry, "--no-audit", "--no-fund", `@vedprakash-m/tenet@${version}`, `@vedprakash-m/tenet-runner@${version}`];
	invoke(process.execPath, args, prefix, cleanPackageEnvironment(process.env));
	for (const [name, bin] of [["tenet", "tenet"], ["tenet-runner", "tenet-runner"]]) {
		const filename = path.join(prefix, ...(process.platform === "win32" ? [] : ["lib"]), "node_modules", "@vedprakash-m", name, "package.json");
		const manifest = JSON.parse(await readFile(filename, "utf8"));
		assertInstalledVersion(manifest.version, version, name);
		const output = invoke(process.execPath, [cliPath(prefix, name), "--version"], prefix, cleanPackageEnvironment(process.env));
		assertInstalledVersion(output.trim(), version, bin);
	}
}

function invokeCommand(command, args, cwd, env, input, expectedStatus) {
	return invoke(command, args, cwd, env, input, expectedStatus);
}

export async function runJourney(journey, commands, prefix, repository, invoke = invokeCommand) {
	const env = cleanPackageEnvironment(await environment(prefix));
	const terminal = path.join(prefix, "terminal.cjs");
	await writeFile(terminal, 'Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });\n');
	const manifest = JSON.parse(await readFile(path.join(prefix, ...(process.platform === "win32" ? [] : ["lib"]), "node_modules", "@vedprakash-m", "tenet", "package.json"), "utf8"));
	for (const command of commands) {
		try {
			let output;
			if (command.startsWith("npm install --global ")) {
				output = invoke(process.execPath, [npmExecutable(), "--version"], repository, env);
			} else if (command === "tenet init") {
				output = invoke(process.execPath, [cliPath(prefix, "tenet"), "init"], repository, {
					...env, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ""} --require="${terminal.replaceAll("\\", "/")}"`.trim(),
				}, "\n".repeat(20));
			} else if (command === "tenet check") {
				output = invoke(process.execPath, [cliPath(prefix, "tenet"), "check"], repository, env, undefined, journey === "existing-repository" ? 1 : 0);
			} else if (command.startsWith("tenet ")) {
				output = invoke(process.execPath, [cliPath(prefix, "tenet"), ...command.slice(6).split(" ")], repository, env);
			} else if (command.startsWith("git ")) {
				output = invoke("git", command.slice(4).match(/"[^"]*"|\S+/g).map((part) => part.replaceAll('"', "")), repository, env);
			} else throw new Error("unsupported documented command");
			if (command === "tenet --version") assertInstalledVersion(output.trim(), manifest.version, "documented tenet --version");
			assertOutput(command, output, journey);
			if (command === "tenet init") {
				for (const filename of ["tenet.yaml", "tenet.lock", "AGENTS.md"]) await mustExist(repository, filename);
				if (journey === "new-project") await mustExist(repository, "tenet/intent.md");
			}
			if (command === "tenet onboard --inventory-only") {
				if (output.includes("Working tree has uncommitted changes.")) throw new Error("onboarding ran on a dirty checkout");
				await mustExist(repository, ".tenet/onboard/assignment.json");
				await mustExist(repository, ".tenet/onboard/inventory.json");
			}
			if (command === "tenet board" && !output.trim()) throw new Error("board output is empty");
		} catch (error) {
			const detail = error.message.startsWith(`${command}: `) ? error.message.slice(command.length + 2) : error.message;
			throw new Error(`${journey}: ${command}: ${detail}`);
		}
	}
}

async function existingFixture(destination) {
	await cp(path.join(root, "test", "quick-start", "existing", "repository"), destination, { recursive: true });
	invoke("git", ["init", "-b", "main"], destination);
	invoke("git", ["-c", "user.name=Tenet Published Proof", "-c", "user.email=published-proof@example.invalid", "add", "."], destination);
	invoke("git", ["-c", "user.name=Tenet Published Proof", "-c", "user.email=published-proof@example.invalid", "commit", "-qm", "Create published proof fixture"], destination);
}

export async function runAll(journeys, run) {
	const failures = [];
	for (const journey of journeys) {
		try { await run(journey); }
		catch (error) { failures.push(error.message.startsWith(`${journey}:`) ? error.message : `${journey}: ${error.message}`); }
	}
	if (failures.length) throw new Error(failures.join("\n\n"));
}

export async function prove(version, options = {}) {
	validateVersion(version);
	const rootDirectory = options.root ?? await mkdtemp(path.join(os.tmpdir(), "tenet-published-"));
	await mkdir(rootDirectory, { recursive: true });
	const prefix = path.join(rootDirectory, "prefix");
	try {
		await installPublished(version, prefix, options.npm, options.invoke);
		const names = ["new-project", "existing-repository"];
		reportPending();
		await runAll(names, async (name) => {
			const repository = path.join(rootDirectory, name);
			await mkdir(repository, { recursive: true });
			if (name === "existing-repository") await existingFixture(repository);
			const document = await readFile(path.join(docs, `${name}.md`), "utf8");
			const commands = documentedCommands(document, name);
			await runJourney(name, commands, prefix, repository, options.invoke);
		});
	} finally {
		if (!options.keep && !options.root) await rm(rootDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
	}
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
	try {
		const args = process.argv.slice(2);
		if (args.length > 2 || (args.length && args[0] !== "--version")) throw new Error("Usage: prove-published.mjs [--version <exact-version>]");
		const version = args[1] ?? process.env.PUBLISHED_VERSION;
		await prove(validateVersion(version));
		console.log(`PASS published quick-start: ${version}`);
	} catch (error) {
		console.error(`published quick-start: ${error.message}`);
		process.exitCode = 1;
	}
}
