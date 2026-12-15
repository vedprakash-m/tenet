import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
	access,
	cp,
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
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, "../..");
const fixturesRoot = path.join(projectRoot, "test", "quick-start");
const newProjectJourney = path.join(
	projectRoot,
	"docs",
	"quick-start",
	"new-project.md",
);
const newProjectStartMarker = "<!-- tenet-quick-start:new-project -->";
const newProjectEndMarker = "<!-- /tenet-quick-start:new-project -->";

export async function documentedNewProjectCommands(filename = newProjectJourney) {
	const text = await readFile(filename, "utf8");
	const start = text.indexOf(newProjectStartMarker);
	const end = text.indexOf(
		newProjectEndMarker,
		start + newProjectStartMarker.length,
	);
	if (start < 0 || end < 0) {
		fail(`Cannot find the new-project journey markers in ${filename}`);
	}
	const block = text.slice(start + newProjectStartMarker.length, end);
	const fence = /~~~sh\r?\n([\s\S]*?)\r?\n~~~/m.exec(block);
	if (!fence?.[1]) fail(`Cannot find the new-project shell commands in ${filename}`);
	return fence[1]
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
}

export function hasNoFindings(output) {
	return /^Check: 0 errors · 0 warnings · 0 advises\s*$/mu.test(output);
}

function fail(message) {
	throw new Error(message);
}

function parseArguments(arguments_) {
	const options = { requireAll: false, keepTemporary: false, fixtures: [] };
	for (let index = 0; index < arguments_.length; index += 1) {
		const argument = arguments_[index];
		if (argument === "--candidate") {
			options.candidate = arguments_[++index];
		} else if (argument?.startsWith("--candidate=")) {
			options.candidate = argument.slice("--candidate=".length);
		} else if (argument === "--fixture") {
			options.fixtures.push(arguments_[++index]);
		} else if (argument === "--require-all") {
			options.requireAll = true;
		} else if (argument === "--keep-temporary") {
			options.keepTemporary = true;
		} else if (argument === "--help") {
			console.log(
				"Usage: prove:quick-start -- --candidate <package.tgz> [--fixture <name>] [--require-all] [--keep-temporary]",
			);
			process.exit(0);
		} else {
			fail(`Unknown argument: ${argument}`);
		}
	}
	if (!options.candidate) fail("Missing --candidate <package.tgz>");
	return options;
}

function findNpmCli() {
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
	const npmCli = candidates.find(
		(candidate) => candidate && existsSync(candidate),
	);
	if (!npmCli) fail("Could not locate npm-cli.js");
	return npmCli;
}

function command(command, arguments_, cwd, environment = process.env) {
	const result = spawnSync(command, arguments_, {
		cwd,
		encoding: "utf8",
		env: environment,
		shell: false,
		timeout: 300_000,
		windowsHide: true,
	});
	if (result.error) throw result.error;
	if (result.status !== 0) {
		fail(
			`${command} ${arguments_.join(" ")} failed in ${cwd}\n${result.stdout}${result.stderr}`,
		);
	}
	return result.stdout;
}

function documentedCommand(commandLine, cwd, environment, capture = false) {
	console.log(`$ ${commandLine}`);
	const result = spawnSync(commandLine, {
		cwd,
		encoding: "utf8",
		env: environment,
		shell: true,
		stdio: capture ? "pipe" : "inherit",
		timeout: 300_000,
		windowsHide: true,
	});
	if (capture) {
		process.stdout.write(result.stdout ?? "");
		process.stderr.write(result.stderr ?? "");
	}
	if (result.error) throw result.error;
	if (result.status !== 0) {
		fail(
			`${commandLine} failed in ${cwd} with ${String(result.status ?? result.signal)}`,
		);
	}
	return result.stdout ?? "";
}

function git(cwd, ...arguments_) {
	return command(
		"git",
		["-c", "core.autocrlf=false", "-c", "core.safecrlf=false", ...arguments_],
		cwd,
	).trim();
}

function tenetJson(cli, repository, ...arguments_) {
	const output = command(
		process.execPath,
		[cli, "--json", "--cwd", repository, ...arguments_],
		repository,
	);
	const envelope = JSON.parse(output);
	if (envelope.ok !== true) {
		fail(
			`tenet ${arguments_.join(" ")} failed:\n${JSON.stringify(envelope.errors, null, 2)}`,
		);
	}
	return envelope;
}

async function readFixture(name) {
	const fixtureDirectory = path.join(fixturesRoot, name);
	const expectation = JSON.parse(
		await readFile(path.join(fixtureDirectory, "expected.json"), "utf8"),
	);
	if (expectation.name !== name) {
		fail(`${name}: expected.json name does not match its directory`);
	}
	if (!Array.isArray(expectation.pending) || expectation.pending.length === 0) {
		fail(`${name}: at least one pending stage is required`);
	}
	return { directory: fixtureDirectory, expectation };
}

async function fixtureNames(selected) {
	if (selected.length > 0) return selected;
	const entries = await readdir(fixturesRoot, { withFileTypes: true });
	return entries
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.sort();
}

async function copyFixture(directory, expectation, scratch) {
	const repository = path.join(scratch, "repositories", expectation.name);
	await mkdir(path.dirname(repository), { recursive: true });
	await cp(path.join(directory, "repository"), repository, { recursive: true });
	git(repository, "init", "--quiet");
	git(repository, "config", "user.name", "Tenet Quick Start");
	git(repository, "config", "user.email", "quick-start@example.invalid");
	git(
		repository,
		"remote",
		"add",
		"origin",
		`https://github.com/tenet-quick-start/${expectation.name}.git`,
	);
	if (expectation.commitBeforeInit !== false) {
		git(repository, "add", ".");
		git(repository, "commit", "-qm", "Create quick-start fixture");
	}
	return repository;
}

async function initialContents(repository, paths) {
	const contents = new Map();
	for (const relative of paths ?? []) {
		contents.set(
			relative,
			await readFile(path.join(repository, relative), "utf8"),
		);
	}
	return contents;
}

async function verifyFixture(repository, expectation, before) {
	for (const relative of expectation.required ?? []) {
		await access(path.join(repository, relative));
	}
	for (const [relative, contents] of before) {
		const after = await readFile(path.join(repository, relative), "utf8");
		if (after !== contents) {
			fail(`${expectation.name}: preserved fixture changed: ${relative}`);
		}
	}
	for (const [relative, requiredText] of Object.entries(
		expectation.contains ?? {},
	)) {
		const contents = await readFile(path.join(repository, relative), "utf8");
		for (const text of requiredText) {
			if (!contents.includes(text)) {
				fail(`${expectation.name}: ${relative} no longer contains ${text}`);
			}
		}
	}
}

function commitAfterInit(repository, expectation) {
	if (expectation.commitBeforeInit !== false) return;
	git(repository, "add", ".");
	git(repository, "commit", "-qm", "Initialize quick-start project");
	console.log(`PASS ${expectation.name}: create the first project commit`);
}

function checkAfterOnboard(installedCli, repository, expectation) {
	if (expectation.checkAfterOnboard !== true) return;
	const check = tenetJson(installedCli, repository, "check");
	if (
		check.command !== "check" ||
		(check.result?.errors?.length ?? check.errors?.length) !== 0
	) {
		fail(`${expectation.name}: check reported findings`);
	}
	console.log(`PASS ${expectation.name}: check reads the seeded specification`);
}

async function proveFixture(fixture, installedCli, scratch) {
	const { directory, expectation } = fixture;
	const repository = await copyFixture(directory, expectation, scratch);
	const initialContent = await initialContents(
		repository,
		expectation.preserve,
	);

	const init = tenetJson(
		installedCli,
		repository,
		"init",
		...(expectation.initArguments ?? ["--yes", "--offline"]),
	);
	if (init.command !== "init")
		fail(`${expectation.name}: init command mismatch`);
	console.log(`PASS ${expectation.name}: initialize from packed candidate`);

	commitAfterInit(repository, expectation);

	const doctor = tenetJson(installedCli, repository, "doctor");
	if (doctor.command !== "doctor") {
		fail(`${expectation.name}: doctor command mismatch`);
	}
	console.log(`PASS ${expectation.name}: doctor reads generated installation`);

	const onboard = tenetJson(
		installedCli,
		repository,
		"onboard",
		"--inventory-only",
	);
	if (onboard.command !== "onboard") {
		fail(`${expectation.name}: onboard command mismatch`);
	}
	await access(path.join(repository, ".tenet", "onboard", "assignment.json"));
	console.log(`PASS ${expectation.name}: onboarding inventory is generated`);

	checkAfterOnboard(installedCli, repository, expectation);

	const board = tenetJson(installedCli, repository, "board");
	if (
		board.command !== "board" ||
		board.result?.read?.main !== git(repository, "rev-parse", "HEAD")
	) {
		fail(`${expectation.name}: board did not read the temporary repository`);
	}
	console.log(`PASS ${expectation.name}: board reads temporary repository`);

	await verifyFixture(repository, expectation, initialContent);

	for (const stage of expectation.pending) {
		if (stage.status !== "pending" || !stage.requires) {
			fail(`${expectation.name}: pending stage is incomplete`);
		}
		console.log(
			`PENDING ${expectation.name}: ${stage.id} (requires ${stage.requires})`,
		);
	}
}

async function proveStarter(installedCli, scratch, candidateVersion, candidate) {
	const repository = path.join(scratch, "repositories", "starter");
	await mkdir(path.dirname(repository), { recursive: true });
	await cp(path.join(projectRoot, "examples", "starter"), repository, {
		recursive: true,
	});
	git(repository, "init", "--quiet");
	git(repository, "config", "user.name", "Tenet Quick Start");
	git(repository, "config", "user.email", "quick-start@example.invalid");
	// The CLI stages a temporary index using this repository's Git settings.
	git(repository, "config", "core.autocrlf", "false");
	git(repository, "config", "core.safecrlf", "false");
	git(
		repository,
		"remote",
		"add",
		"origin",
		"https://github.com/tenet-quick-start/starter.git",
	);
	git(repository, "add", ".");
	git(repository, "commit", "-qm", "Create starter proof repository");

	const lockPath = path.join(repository, "tenet.lock");
	let lock = JSON.parse(await readFile(lockPath, "utf8"));
	if (lock.version !== candidateVersion) {
		tenetJson(installedCli, repository, "upgrade", "--offline");
		lock = JSON.parse(await readFile(lockPath, "utf8"));
	}
	// The checkout's provisional digest describes the source build. The installed
	// candidate is the tested tarball, so pin its bytes in this disposable starter.
	if (lock["x-integrity-source"] === "local") {
		lock.integrity = `sha512-${createHash("sha512").update(await readFile(candidate)).digest("base64")}`;
		delete lock["x-integrity-source"];
		const lockText = `${JSON.stringify(lock, null, 2)}\n`;
		const manifestPath = path.join(repository, ".tenet", "manifest.json");
		const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
		const entry = manifest.created.find(({ path: name }) => name === "tenet.lock");
		entry.sha256 = createHash("sha256").update(lockText).digest("hex");
		await writeFile(lockPath, lockText);
		await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
	}
	const doctor = tenetJson(installedCli, repository, "doctor");
	if (doctor.command !== "doctor") fail("starter: doctor command mismatch");

	const onboard = tenetJson(
		installedCli,
		repository,
		"onboard",
		"--inventory-only",
	);
	if (onboard.command !== "onboard") fail("starter: onboard command mismatch");
	await access(path.join(repository, ".tenet", "onboard", "assignment.json"));

	const board = tenetJson(installedCli, repository, "board");
	if (
		board.command !== "board" ||
		board.result?.read?.main !== git(repository, "rev-parse", "HEAD")
	) {
		fail("starter: board did not read the starter repository");
	}

	const check = tenetJson(installedCli, repository, "check");
	if (check.command !== "check") fail("starter: check command mismatch");
	if ((check.result?.errors?.length ?? check.errors?.length) !== 0) {
		fail("starter: check reported findings");
	}

	const verify = tenetJson(
		installedCli,
		repository,
		"verify",
		"--local",
		"--run-checks",
	);
	if (verify.command !== "verify" || verify.result?.bundle?.checks.length !== 1) {
		fail("starter: verify did not run the configured check");
	}
	const starterCheck = verify.result.bundle.checks[0];
	if (starterCheck.name !== "test" || starterCheck.outcome !== "success") {
		fail("starter: configured test check did not pass");
	}
	console.log(
		"PASS starter: shipped payload runs its configured check with the packed candidate",
	);
}

async function proveDocumentedNewProject(candidate, scratch) {
	const repository = path.join(scratch, "repositories", "documented-new-project");
	const prefix = path.join(scratch, "documented-npm-prefix");
	await mkdir(repository, { recursive: true });
	await mkdir(prefix, { recursive: true });
	if (candidate.includes('"')) {
		fail("The candidate path cannot contain a double quote");
	}
	const integrity = `sha512-${createHash("sha512")
		.update(await readFile(candidate))
		.digest("base64")}`;
	const pathKey =
		Object.keys(process.env).find((key) => key.toLowerCase() === "path") ??
		"PATH";
	const npmPrefixKey =
		Object.keys(process.env).find(
			(key) => key.toLowerCase() === "npm_config_prefix",
		) ?? "npm_config_prefix";
	const globalBin =
		process.platform === "win32" ? prefix : path.join(prefix, "bin");
	const environment = {
		...process.env,
		GIT_AUTHOR_NAME: "Tenet Quick Start",
		GIT_AUTHOR_EMAIL: "quick-start@example.invalid",
		GIT_COMMITTER_NAME: "Tenet Quick Start",
		GIT_COMMITTER_EMAIL: "quick-start@example.invalid",
		TENET_INSTALL_INTEGRITY: integrity,
		npm_config_audit: "false",
		npm_config_fund: "false",
		[npmPrefixKey]: prefix,
		[pathKey]: `${globalBin}${path.delimiter}${process.env[pathKey] ?? ""}`,
	};
	for (const documented of await documentedNewProjectCommands()) {
		const commandLine = documented.startsWith("npm install --global ")
			? `npm install --global "${candidate}"`
			: documented;
		const output = documentedCommand(
			commandLine,
			repository,
			environment,
			documented === "tenet check",
		);
		if (documented === "tenet check" && !hasNoFindings(output)) {
			fail("The documented tenet check must produce no findings");
		}
	}
	await access(path.join(repository, "tenet", "intent.md"));
	console.log(
		"PASS documented new project: packed candidate runs the marked journey with no findings",
	);
}

async function main() {
	const options = parseArguments(process.argv.slice(2));
	const candidate = await realpath(path.resolve(options.candidate));
	await access(candidate);
	if (!candidate.endsWith(".tgz")) fail("--candidate must name a .tgz file");

	const scratch = await mkdtemp(path.join(os.tmpdir(), "tenet-quick-start-"));
	let completed = false;
	try {
		const tooling = path.join(scratch, "tooling");
		await mkdir(tooling);
		await writeFile(
			path.join(tooling, "package.json"),
			`${JSON.stringify({ name: "tenet-quick-start-proof", private: true }, null, 2)}\n`,
		);
		const npmCli = findNpmCli();
		command(
			process.execPath,
			[
				npmCli,
				"install",
				"--ignore-scripts",
				"--no-audit",
				"--no-fund",
				"--prefer-offline",
				candidate,
			],
			tooling,
		);
		const installedRoot = path.join(
			tooling,
			"node_modules",
			"@vedprakash-m",
			"tenet",
		);
		const installed = JSON.parse(
			await readFile(path.join(installedRoot, "package.json"), "utf8"),
		);
		const installedCli = path.join(installedRoot, "dist", "cli.js");
		const versionOutput = command(
			process.execPath,
			[installedCli, "--version"],
			tooling,
		).trim();
		if (versionOutput !== installed.version) {
			fail(
				`Installed CLI ${versionOutput} does not match package ${installed.version}`,
			);
		}
		console.log(
			`PASS candidate: ${installed.name}@${installed.version} from ${path.basename(candidate)}`,
		);

		await proveDocumentedNewProject(candidate, scratch);
		const selected = await fixtureNames(options.fixtures);
		for (const name of selected) {
			await proveFixture(await readFixture(name), installedCli, scratch);
		}
		await proveStarter(installedCli, scratch, installed.version, candidate);
		completed = true;
		if (options.requireAll) {
			fail(
				"--require-all failed: runner and qualifying-host stages are still pending",
			);
		}
		console.log(
			`Quick-start groundwork passed for ${selected.length} fixtures and the shipped starter; pending stages were not counted as passes.`,
		);
	} finally {
		if (options.keepTemporary || !completed) {
			console.log(`Temporary proof data retained at ${scratch}`);
		} else {
			await rm(scratch, {
				recursive: true,
				force: true,
				maxRetries: 10,
				retryDelay: 100,
			});
		}
	}
}

const invoked =
	process.argv[1] &&
	path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
	await main();
}
