#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import process from "node:process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");

function option(name, fallback) {
	const index = process.argv.slice(2).indexOf(name);
	if (index < 0) return fallback;
	const value = process.argv[index + 3];
	if (!value || value.startsWith("--")) {
		throw new Error(`${name} needs a value`);
	}
	return value;
}

const sandbox = path.resolve(option("--sandbox", process.cwd()));
const repository = option("--repo", "");
const bot = option("--bot", "");
const base = option("--base", "main");
const adapterOption = option("--adapters", "command,copilot-cli");
const adapters = adapterOption.split(",").filter(Boolean);
const runner = option(
	"--runner",
	path.join(repoRoot, "runner", "dist", "cli.js"),
);
const output = path.resolve(
	option(
		"--output",
		path.join(
			os.tmpdir(),
			`tenet-cp-0055-live-proof-${new Date().toISOString().replaceAll(":", "-")}.json`,
		),
	),
);

if (!repository || !bot) {
	throw new Error(
		"usage: node live-sandbox-proof.mjs --sandbox <checkout> --repo <owner/name> --bot <login> [--base main] [--adapters command,copilot-cli]",
	);
}
if (
	adapters.length === 0 ||
	adapters.some((adapter) => !["command", "copilot-cli"].includes(adapter))
) {
	throw new Error("--adapters must contain command and/or copilot-cli");
}

const run = (command, args, { cwd = sandbox, json = false } = {}) => {
	const result = spawnSync(command, args, {
		cwd,
		encoding: "utf8",
		env: process.env,
		windowsHide: true,
	});
	if (result.status !== 0) {
		throw new Error(
			`${command} ${args.join(" ")}\n${result.stdout}${result.stderr}`,
		);
	}
	const stdout = result.stdout.trim();
	return json ? JSON.parse(stdout) : stdout;
};

const runnerArgs = (args) => [
	runner,
	...args,
	"--json",
	"--cwd",
	sandbox,
	"--allow-untested",
	"--keep-transcripts",
];
const readOnlyRunnerJson = (args) =>
	run(process.execPath, runnerArgs(args), { json: true });
const repositoryFromOrigin = (remote) => {
	const trimmed = remote.trim();
	const match =
		trimmed.match(
			/^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/]+\/[^/]+?)(?:\.git)?$/i,
		) ?? [];
	const repository = match[1];
	if (!repository) {
		throw new Error(`sandbox origin is not a GitHub repository: ${trimmed}`);
	}
	return repository;
};
const repositoryDetails = run(
	"gh",
	["repo", "view", repository, "--json", "nameWithOwner,visibility"],
	{ cwd: repoRoot, json: true },
);
const sandboxRepository = repositoryDetails.nameWithOwner;
const sandboxVisibility = repositoryDetails.visibility;
if (sandboxVisibility !== "PUBLIC") {
	throw new Error(`${repository} is not public; refusing a real-sandbox proof`);
}
const login = run("gh", ["api", "user", "--jq", ".login"], { cwd: repoRoot });
if (login !== bot) {
	throw new Error(
		`active gh identity is ${login}, expected configured bots[] identity ${bot}`,
	);
}
const originRepository = repositoryFromOrigin(
	run("git", ["remote", "get-url", "origin"]),
);
if (originRepository.toLowerCase() !== sandboxRepository.toLowerCase()) {
	throw new Error(
		`sandbox origin is ${originRepository}, expected ${sandboxRepository}`,
	);
}
if (run("git", ["status", "--short"])) {
	throw new Error("sandbox must be clean before the live proof starts");
}
run("git", ["fetch", "origin", base]);
const originBase = `origin/${base}`;
const defaultOriginBase = run("git", [
	"symbolic-ref",
	"--short",
	"refs/remotes/origin/HEAD",
]);
if (originBase !== defaultOriginBase) {
	throw new Error(
		`--base ${base} is not the origin default ${defaultOriginBase}`,
	);
}
const baseCommit = run("git", ["rev-parse", `${originBase}^{commit}`]);
run(process.execPath, [runner, "doctor", "--json", "--cwd", sandbox]);
run("tenet", ["check"], { cwd: sandbox });

const temporary = await mkdtemp(
	path.join(os.tmpdir(), "tenet-cp-0055-live-proof-"),
);
const host = path.join(temporary, "host.mjs");
const config = path.join(sandbox, ".tenet", "runner.yaml");
const configBackup = path.join(temporary, "runner.yaml.previous");
let hadConfig = false;
try {
	try {
		await stat(config);
		hadConfig = true;
		await writeFile(configBackup, await readFile(config));
	} catch (error) {
		if (error?.code !== "ENOENT") throw error;
	}
	await mkdir(path.dirname(config), { recursive: true });
	await writeFile(
		host,
		`#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
const [, , , , assignment] = process.argv;
if (!assignment) throw new Error("assignment is required");
await readFile(assignment, "utf8");
const content = "CP-0055 live proof\\n";
await writeFile("candidate.txt", content);
const digest = createHash("sha256").update(content).digest("hex");
process.stdout.write(JSON.stringify({
  outputs: ["candidate.txt@sha256:" + digest],
  summary: { adapter: "command" }
}) + "\\n");
`,
	);
	await writeFile(
		config,
		`${JSON.stringify({
			schema_version: 1,
			default_adapter: adapters[0],
			adapters: {
				command: {
					argv: [
						process.execPath,
						host,
						"{card}",
						"{skill}",
						"{assignment}",
					],
				},
				"copilot-cli": { executable: "copilot" },
			},
			limits: { timeout_minutes: 30, ci_wait_minutes: 30 },
			transcripts: "keep",
		})}\n`,
	);

	const entries = [];
	const prompt = createInterface({ input: process.stdin, output: process.stdout });
	try {
		for (const adapter of adapters) {
			const started = readOnlyRunnerJson([
				"start",
				"--new",
				"--title",
				`CP-0055 live ${adapter} proof`,
				"--type",
				"feature",
				"--work-type",
				"code",
				"--lane",
				"careful",
				"--base",
				originBase,
				"--adapter",
				adapter,
				"--until",
				"approval",
			]);
			const work = started?.works?.[0]?.work;
			if (!work) throw new Error(`runner did not return the ${adapter} work`);
			const reservationFile = path.join(
				sandbox,
				".tenet",
				"runner",
				"works",
				`${work}.json`,
			);
			const approvalReservation = JSON.parse(
				await readFile(reservationFile, "utf8"),
			);
			const pull = approvalReservation.receipts?.pull_request;
			if (!pull?.number) throw new Error(`${work} has no pull-request receipt`);
			const pullUrl = `https://github.com/${sandboxRepository}/pull/${pull.number}`;
			await prompt.question(
				`${pullUrl}\nThe bots[] account opened this draft. Use the Owner account to make the required approval in the live sandbox, then press Enter. This script never approves or merges.\n`,
			);
			const completed = readOnlyRunnerJson([
				"start",
				work,
				"--adapter",
				adapter,
				"--until",
				"done",
				"--wait-minutes",
				"30",
			]);
			const status = readOnlyRunnerJson(["status", work]);
			const details = run(
				"gh",
				[
					"pr",
					"view",
					String(pull.number),
					"--repo",
					repository,
					"--json",
					"url,headRefOid,baseRefOid,isDraft,reviews,statusCheckRollup",
				],
				{ cwd: repoRoot, json: true },
			);
			const reservation = JSON.parse(await readFile(reservationFile, "utf8"));
			entries.push({
				adapter,
				work,
				started,
				completed,
				status,
				pullRequest: details,
				reservation: {
					phase: reservation.phase,
					attempt: reservation.attempt,
					branch: reservation.branch,
					run_id: reservation.run_id,
					host_identity: reservation.host_identity,
					receipts: reservation.receipts,
				},
			});
		}
	} finally {
		prompt.close();
	}

	const evidence = {
		schema_version: 1,
		repository: sandboxRepository,
		visibility: sandboxVisibility,
		bot,
		base,
		base_ref: originBase,
		base_commit: baseCommit,
		tenet_revision: run("git", ["rev-parse", "HEAD"], { cwd: repoRoot }),
		recorded_at: new Date().toISOString(),
		entries,
	};
	await mkdir(path.dirname(output), { recursive: true });
	await writeFile(output, `${JSON.stringify(evidence, null, 2)}\n`);
	process.stdout.write(`Evidence: ${output}\n`);
} finally {
	if (hadConfig) {
		await writeFile(config, await readFile(configBackup));
	} else {
		await rm(config, { force: true });
	}
	await rm(temporary, { recursive: true, force: true });
}
