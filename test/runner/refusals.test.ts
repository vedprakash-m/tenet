import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

function capture(): { stream: NodeJS.WritableStream; text: () => string } {
	let output = "";
	return {
		stream: new Writable({
			write(chunk, _encoding, callback) {
				output += chunk.toString();
				callback();
			},
		}),
		text: () => output,
	};
}

const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], {
	cwd: root,
	encoding: "utf8",
	shell: process.platform === "win32",
});
assert.equal(build.status, 0, build.stdout + build.stderr);

const {
	commandAdapter,
	commandForge,
	loadConfig,
	reserve,
	saveReservation,
	start,
} = await import("../../runner/dist/index.js");
const { help, runCli } = await import("../../runner/dist/cli.js");
const {
	executableExists,
	githubCliEnvironmentError,
	resolveWindowsExecutable,
	runTool,
} = await import("../../runner/dist/tools.js");

test("runner reports malformed YAML as runner configuration", async () => {
	const repo = await tmpRepo("runner-malformed-config");
	try {
		await repo.write("README.md", "malformed runner config\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial malformed config proof"]);
		await repo.write(".tenet/runner.yaml", "schema_version: 1\nlimits: [\n");
		await assert.rejects(loadConfig(repo.path), {
			code: "TN-RUNNER-CONFIG",
		});
	} finally {
		await repo.cleanup();
	}
});

test("runner reports config errors before a missing adapter", async () => {
	const repo = await tmpRepo("runner-config-before-adapter");
	try {
		await repo.write("README.md", "config before adapter\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial config ordering proof"]);
		await repo.write(
			".tenet/runner.yaml",
			`${JSON.stringify({
				schema_version: 1,
				default_adapter: "command",
				adapters: {
					command: { argv: ["tenet-definitely-missing-host"] },
				},
				limits: { usd_per_step: 1 },
			})}\n`,
		);
		await assert.rejects(
			start({
				cwd: repo.path,
				works: ["pr-1"],
				allowUntested: true,
			}),
			{ code: "TN-RUNNER-CONFIG" },
		);
	} finally {
		await repo.cleanup();
	}
});

test("runner maps a missing GitHub CLI to an environment error", async () => {
	const path = process.env.PATH;
	process.env.PATH = "";
	try {
		await assert.rejects(
			commandForge.headForPullRequest({ cwd: root, number: 1 }),
			{ code: "TN-ENV-GIT-FAILED" },
		);
	} finally {
		if (path === undefined) delete process.env.PATH;
		else process.env.PATH = path;
	}
});

test("runner maps missing GitHub sign-in to an environment error", () => {
	const error = new Error("gh pr view failed") as Error & {
		result: { code: number; stdout: string; stderr: string };
	};
	error.result = {
		code: 1,
		stdout: "",
		stderr: "To get started with GitHub CLI, run: gh auth login",
	};
	const mapped = githubCliEnvironmentError(error);
	assert.equal(mapped?.code, "TN-ENV-GIT-FAILED");
	assert.equal(mapped?.exitCode, 3);
});

test("runner maps missing Git remotes to an environment error", () => {
	const error = new Error("gh pr view failed") as Error & {
		result: { code: number; stdout: string; stderr: string };
	};
	error.result = { code: 1, stdout: "", stderr: "no git remotes found" };
	const mapped = githubCliEnvironmentError(error);
	assert.equal(mapped?.code, "TN-ENV-GIT-FAILED");
	assert.equal(mapped?.exitCode, 3);
	assert.match(mapped?.fix ?? "", /origin remote/);
});

test("runner reports a missing git remote as an environment refusal for pr-n", async () => {
	const repo = await tmpRepo("runner-quick-pr-lookup");
	try {
		await repo.write("README.md", "quick lookup refusal\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial quick lookup refusal"]);
		await repo.write(
			".tenet/runner.yaml",
			`${JSON.stringify({
				schema_version: 1,
				default_adapter: "command",
				adapters: { command: { argv: [process.execPath, "-e", "0"] } },
				limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
				transcripts: "drop",
			})}\n`,
		);
		const result = await start({
			cwd: repo.path,
			works: ["pr-1"],
			adapter: "command",
			allowUntested: true,
			forge: {
				async headForPullRequest() {
					throw new Error("gh: no git remotes found");
				},
			},
		});
		assert.deepEqual(result.works, [
			{ work: "pr-1", state: "refused", attempt: 0, code: "TN-ENV-GIT-FAILED" },
		]);
		assert.notEqual(result.works[0]?.code, "TN-INTERNAL");
		const ordinary = await start({
			cwd: repo.path,
			works: ["pr-1"],
			adapter: "command",
			allowUntested: true,
			forge: {
				async headForPullRequest() {
					throw new Error("pull request not found");
				},
			},
		});
		assert.deepEqual(ordinary.works, [
			{ work: "pr-1", state: "refused", attempt: 0, code: "TN-WORK-STALE" },
		]);
	} finally {
		await repo.cleanup();
	}
});

test("runner reports quick pull-request detail failures as work refusals", async () => {
	const repo = await tmpRepo("runner-quick-pr-details");
	const remoteRoot = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-detail-origin-"),
	);
	const remote = path.join(remoteRoot, "origin.git");
	const work = "pr-194";
	const branch = "tenet/pr-194-details";
	try {
		await repo.write("README.md", "quick details refusal\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial quick details refusal"]);
		repo.git(["branch", "-m", "main"]);
		spawnSync("git", ["init", "--bare", remote], { encoding: "utf8" });
		spawnSync(
			"git",
			[`--git-dir=${remote}`, "symbolic-ref", "HEAD", "refs/heads/main"],
			{ encoding: "utf8" },
		);
		repo.git(["remote", "add", "origin", remote]);
		repo.git(["push", "-u", "origin", "main"]);
		repo.git(["branch", branch]);
		repo.git(["push", "origin", branch]);
		repo.git(["remote", "set-head", "origin", "main"]);
		await repo.write(
			".tenet/runner.yaml",
			`${JSON.stringify({
				schema_version: 1,
				default_adapter: "command",
				adapters: { command: { argv: [process.execPath, "-e", "0"] } },
				limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
				transcripts: "drop",
			})}\n`,
		);
		const result = await start({
			cwd: repo.path,
			works: [work],
			adapter: "command",
			allowUntested: true,
			core: {
				async workNext() {
					return {
						records_revision: null,
						work: {
							alias: work,
							id: work,
							station: "build",
							status: "active",
							lane: "quick",
							endpoint: null,
						},
						next_actions: [
							{
								who: "agent",
								action: "run-loop",
								command: `tenet assign --step work --work ${work}`,
							},
						],
					};
				},
			},
			forge: {
				async headForPullRequest() {
					return branch;
				},
				async detailsForPullRequest() {
					throw new Error("pull request details unavailable");
				},
			},
		});
		assert.deepEqual(result.works, [
			{
				work,
				state: "refused",
				attempt: 0,
				code: "TN-WORK-STALE",
			},
		]);
		await assert.rejects(
			stat(path.join(repo.path, ".tenet", "runner", "works", `${work}.json`)),
			/ENOENT/,
		);
	} finally {
		await rm(remoteRoot, { recursive: true, force: true });
		await repo.cleanup();
	}
});

test("runner refuses new work without origin before creating state", async () => {
	const repo = await tmpRepo("runner-new-no-origin");
	let workNewCalls = 0;
	try {
		await repo.write("README.md", "no origin\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial no origin proof"]);
		await repo.write(
			".tenet/runner.yaml",
			`${JSON.stringify({
				schema_version: 1,
				default_adapter: "command",
				adapters: { command: { argv: [process.execPath, "-e", "0"] } },
				limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
				transcripts: "drop",
			})}\n`,
		);
		const result = await start({
			cwd: repo.path,
			adapter: "command",
			allowUntested: true,
			newWork: {
				title: "No origin",
				type: "feature",
				workType: "code",
				lane: "careful",
				base: "HEAD",
			},
			core: {
				async workNew() {
					workNewCalls += 1;
					throw new Error("new work should not run");
				},
			},
		});
		assert.deepEqual(result.works, [
			{
				work: "No origin",
				state: "refused",
				attempt: 0,
				code: "TN-ENV-GIT-FAILED",
			},
		]);
		assert.equal(workNewCalls, 0);
		await assert.rejects(
			stat(path.join(repo.path, ".tenet", "runner", "works")),
			/ENOENT/,
		);
	} finally {
		await repo.cleanup();
	}
});

test("runner refuses an unknown new-work base before creating state", async () => {
	const repo = await tmpRepo("runner-new-unknown-base");
	let workNewCalls = 0;
	try {
		await repo.write("README.md", "unknown base\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial unknown base proof"]);
		repo.git(["remote", "add", "origin", repo.path]);
		await repo.write(
			".tenet/runner.yaml",
			`${JSON.stringify({
				schema_version: 1,
				default_adapter: "command",
				adapters: { command: { argv: [process.execPath, "-e", "0"] } },
				limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
				transcripts: "drop",
			})}\n`,
		);
		const result = await start({
			cwd: repo.path,
			adapter: "command",
			allowUntested: true,
			newWork: {
				title: "Unknown base",
				type: "feature",
				workType: "code",
				lane: "careful",
				base: "missing-base",
			},
			core: {
				async workNew() {
					workNewCalls += 1;
					throw new Error("new work should not run");
				},
			},
		});
		assert.deepEqual(result.works, [
			{
				work: "Unknown base",
				state: "refused",
				attempt: 0,
				code: "TN-USAGE-WORK",
			},
		]);
		assert.equal(workNewCalls, 0);
		await assert.rejects(
			stat(path.join(repo.path, ".tenet", "runner", "works")),
			/ENOENT/,
		);
	} finally {
		await repo.cleanup();
	}
});

test("runner reports the new title and both base options when origin HEAD is unset", async (t) => {
	const repo = await tmpRepo("runner-new-default-base");
	t.after(repo.cleanup);
	await repo.write("README.md", "default base\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "initial"]);
	repo.git(["remote", "add", "origin", repo.path]);
	await repo.write(".tenet/runner.yaml", `${JSON.stringify({
		schema_version: 1, default_adapter: "command",
		adapters: { command: { argv: [process.execPath, "-e", "0"] } },
	})}\n`);
	const findings: Array<{ code: string; fix: string }> = [];
	const result = await start({
		cwd: repo.path, adapter: "command", allowUntested: true,
		newWork: { title: "Windows base", type: "feature", workType: "code", lane: "careful" },
		onError: (finding) => findings.push(finding),
	});
	assert.deepEqual(result.works, [{ work: "Windows base", state: "refused", attempt: 0, code: "TN-USAGE-WORK" }]);
	assert.equal(findings[0]?.code, "TN-USAGE-WORK");
	assert.match(findings[0]?.fix ?? "", /--base <branch>/);
	assert.match(findings[0]?.fix ?? "", /git remote set-head origin --auto/);
	await assert.rejects(stat(path.join(repo.path, ".tenet", "runner", "works")), /ENOENT/);
});

test("runner restores work state when launch refuses before a host", async () => {
	const repo = await tmpRepo("runner-restore-refusal");
	const remoteRoot = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-restore-origin-"),
	);
	const remote = path.join(remoteRoot, "origin.git");
	const work = "pr-194";
	const branch = "tenet/pr-194-refusal";
	const worktree = path.join(repo.path, ".tenet", "runs", work, "worktree");
	try {
		await repo.write("README.md", "restore refusal\n");
		await repo.write("kit/agents/builder.md", "# Builder\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial restore refusal"]);
		repo.git(["branch", "-m", "main"]);
		spawnSync("git", ["init", "--bare", remote], { encoding: "utf8" });
		spawnSync(
			"git",
			[`--git-dir=${remote}`, "symbolic-ref", "HEAD", "refs/heads/main"],
			{ encoding: "utf8" },
		);
		repo.git(["remote", "add", "origin", remote]);
		repo.git(["push", "-u", "origin", "main"]);
		repo.git(["branch", branch]);
		repo.git(["push", "origin", branch]);
		repo.git(["remote", "set-head", "origin", "main"]);
		await repo.write(
			".tenet/runner.yaml",
			`${JSON.stringify({
				schema_version: 1,
				default_adapter: "command",
				adapters: { command: { argv: [process.execPath, "-e", "0"] } },
				limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
				transcripts: "drop",
			})}\n`,
		);
		const prior = (
			await reserve(
				repo.path,
				work,
				worktree,
				branch,
				new Date(Date.now() + 1_800_000),
			)
		).reservation;
		prior.phase = "stopped";
		prior.stop_state = "stopped";
		prior.recovery_action = "Original state";
		await saveReservation(repo.path, prior);
		const before = await readFile(
			path.join(repo.path, ".tenet", "runner", "works", `${work}.json`),
			"utf8",
		);
		const result = await start({
			cwd: repo.path,
			works: [work],
			adapter: "command",
			allowUntested: true,
			core: {
				async workNext() {
					return {
						records_revision: null,
						work: {
							alias: work,
							id: work,
							station: "build",
							status: "active",
							lane: "quick",
							endpoint: null,
						},
						next_actions: [
							{
								who: "agent",
								action: "run-loop",
								command: `tenet assign --step work --work ${work}`,
							},
						],
					};
				},
				async recordRun() {
					return {};
				},
			},
			forge: {
				async headForPullRequest() {
					return branch;
				},
			},
			beforeHostStart: async () => {
				throw {
					code: "TN-RUNNER-CONFIG",
					message: "simulated pre-host refusal",
					exitCode: 2,
				};
			},
		});
		assert.deepEqual(result.works, [
			{
				work,
				state: "refused",
				attempt: 0,
				code: "TN-RUNNER-CONFIG",
			},
		]);
		const after = await readFile(
			path.join(repo.path, ".tenet", "runner", "works", `${work}.json`),
			"utf8",
		);
		assert.equal(after, before);
	} finally {
		await rm(remoteRoot, { recursive: true, force: true });
		await repo.cleanup();
	}
});

test("runner CLI includes per-work failures in --json errors", async () => {
	const repo = await tmpRepo("runner-cli-errors");
	const stdout = capture();
	const stderr = capture();
	try {
		await repo.write("README.md", "CLI errors\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial CLI error proof"]);
		await repo.write(
			".tenet/runner.yaml",
			`${JSON.stringify({
				schema_version: 1,
				default_adapter: "command",
				adapters: { command: { argv: [process.execPath, "-e", "0"] } },
				limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
				transcripts: "drop",
			})}\n`,
		);
		const exitCode = await runCli({
			argv: [
				"start",
				"missing-work",
				"--adapter",
				"command",
				"--allow-untested",
				"--json",
				"--cwd",
				repo.path,
			],
			stdout: stdout.stream,
			stderr: stderr.stream,
		});
		assert.equal(exitCode, 2);
		const envelope = JSON.parse(stdout.text());
		assert.equal(envelope.ok, false);
		assert.equal(envelope.errors.length, 1);
		assert.equal(envelope.errors[0].code, "TN-USAGE-WORK");
		assert.match(envelope.errors[0].message, /No branch found/);
		assert.equal(stderr.text(), "");
	} finally {
		await repo.cleanup();
	}
});

test("runner CLI renders human text without --json", async () => {
	const repo = await tmpRepo("runner-cli-human");
	const stdout = capture();
	const stderr = capture();
	try {
		await repo.write("README.md", "CLI human output\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial CLI human proof"]);
		const exitCode = await runCli({
			argv: ["doctor", "--cwd", repo.path],
			stdout: stdout.stream,
			stderr: stderr.stream,
		});
		assert.equal(exitCode, 0);
		assert.equal(stdout.text(), "");
		assert.match(stderr.text(), /^adapters:\n/);
		assert.doesNotMatch(stderr.text(), /^\s*\{/);
		assert.match(stderr.text(), /bots_hint: /);
	} finally {
		await repo.cleanup();
	}
});

test("runner help documents every option and configuration key", async () => {
	const output = help();
	for (const value of [
		"--adapter claude-code|copilot-cli|command",
		"--until approval|pull-request|done",
		"--wait-minutes",
		"--parallel",
		"--allow-untested",
		"--keep-transcripts",
		"--title",
		"--type",
		"--work-type",
		"--lane quick|careful|deep",
		"--base",
		"--release-uncertain",
		"--qualify claude-code|copilot-cli",
		"--json",
		"--cwd",
		"schema_version: 1",
		"default_adapter:",
		"adapters.claude-code.executable",
		"adapters.copilot-cli.executable",
		"adapters.command.argv",
		"limits.timeout_minutes",
		"limits.ci_wait_minutes",
		"limits.usd_per_step",
		"allow_unenforced_usd",
		"transcripts:",
	]) {
		assert.ok(output.includes(value), value);
	}
	const reference = await readFile(
		path.join(root, "docs", "reference-runner.md"),
		"utf8",
	);
	for (const value of [
		"claude-code",
		"copilot-cli",
		"command",
		"approval",
		"pull-request",
		"done",
		"--wait-minutes",
		"--parallel",
		"--allow-untested",
		"--keep-transcripts",
		"--new",
		"--release-uncertain",
		"--qualify",
		"schema_version",
		"default_adapter",
		"adapters.command.argv",
		"limits.timeout_minutes",
		"limits.ci_wait_minutes",
		"limits.usd_per_step",
		"allow_unenforced_usd",
		"transcripts",
	]) {
		assert.ok(reference.includes(value), value);
	}
});

test("runner reports missing and non-git --cwd directories as TN-ENV-NOT-GIT (exit 3)", async () => {
	const rootDir = await mkdtemp(path.join(os.tmpdir(), "tenet-runner-nongit-"));
	const missingDir = path.join(rootDir, "does-not-exist");
	try {
		for (const target of [missingDir, rootDir]) {
			const out = capture();
			const err = capture();
			const code = await runCli({
				argv: ["doctor", "--cwd", target, "--json"],
				stdout: out.stream,
				stderr: err.stream,
			});
			assert.equal(code, 3, out.text() + err.text());
			const parsed = JSON.parse(out.text()) as {
				ok: boolean;
				errors: Array<{ code: string }>;
			};
			assert.equal(parsed.ok, false);
			assert.equal(parsed.errors[0]?.code, "TN-ENV-NOT-GIT");
		}
	} finally {
		await rm(rootDir, { recursive: true, force: true });
	}
});

test("runner preserves non-ASCII paths and arguments when launching command adapter", async () => {
	const base = await realpath(
		await mkdtemp(path.join(os.tmpdir(), "tenet-runner-utf8-")),
	);
	const workdir = path.join(base, "café-日本語 repo");
	const card = path.join(workdir, "card-日本語.md");
	const skill = path.join(workdir, "skill-café.md");
	const assignment = path.join(workdir, "assignment-日本語.json");
	const host = path.join(workdir, "host.mjs");
	const recordFile = path.join(workdir, "seen.json");
	try {
		await mkdir(workdir, { recursive: true });
		await writeFile(card, "card\n", "utf8");
		await writeFile(skill, "skill\n", "utf8");
		await writeFile(assignment, "{}\n", "utf8");
		await writeFile(
			host,
			`import fs from "node:fs";
fs.writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }), "utf8");
console.log(JSON.stringify({ outputs: [] }));
`,
			"utf8",
		);
		const adapter = commandAdapter({
			argv: [process.execPath, host, "{card}", "{skill}", "{assignment}"],
		});
		const started = await adapter.start({
			attempt: 1,
			workdir,
			card,
			skill,
			assignment_path: assignment,
			timeout_minutes: 1,
			keep_transcript: false,
			log_path: path.join(workdir, "run.log"),
		});
		let status = await adapter.status(started.run_id);
		while (status.state === "running") {
			await new Promise((resolve) => setTimeout(resolve, 100));
			status = await adapter.status(started.run_id);
		}
		assert.equal(status.state, "done");
		const seen = JSON.parse(await readFile(recordFile, "utf8")) as {
			cwd: string;
			args: string[];
		};
		assert.equal(await realpath(seen.cwd), await realpath(workdir));
		assert.deepEqual(seen.args, [card, skill, assignment]);
	} finally {
		await rm(base, { recursive: true, force: true });
	}
});

test("runner doctor handles .cmd/.bat host shims cleanly on Windows", {
	skip: process.platform !== "win32",
}, async () => {
	const repo = await tmpRepo("runner-win-cmd-shim");
	const binDir = await mkdtemp(path.join(os.tmpdir(), "tenet runner cmd bin "));
	const prevPath = process.env.PATH;
	try {
		await repo.write("README.md", "shim proof\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial shim proof"]);
		await writeFile(
			path.join(binDir, "fake-claude.cmd"),
			"@echo off\r\necho claude 2.0.0\r\n",
			"utf8",
		);
		await repo.write(
			".tenet/runner.yaml",
			"schema_version: 1\ndefault_adapter: claude-code\nadapters:\n  claude-code:\n    executable: fake-claude\n",
		);
		process.env.PATH = `${binDir}${path.delimiter}${prevPath ?? ""}`;
		const out = capture();
		const err = capture();
		const code = await runCli({
			argv: ["doctor", "--cwd", repo.path, "--json"],
			stdout: out.stream,
			stderr: err.stream,
		});
		assert.equal(code, 0, out.text() + err.text());
		const parsed = JSON.parse(out.text()) as {
			result: { adapters: Array<{ name: string; version: string | null }> };
		};
		const claude = parsed.result.adapters.find((a) => a.name === "claude-code");
		assert.equal(claude?.version, "2.0.0");
	} finally {
		if (prevPath === undefined) delete process.env.PATH;
		else process.env.PATH = prevPath;
		await rm(binDir, { recursive: true, force: true });
		await repo.cleanup();
	}
});

test("resolveWindowsExecutable searches PATH only and ignores planted cwd shims", {
	skip: process.platform !== "win32",
}, async () => {
	const repo = await tmpRepo("runner-win-no-cwd-shadow");
	const binDir = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-path-bin-"),
	);
	const prevPath = process.env.PATH;
	try {
		await repo.write("fake-claude.cmd", "@echo off\r\necho claude 9.9.9\r\n");
		await repo.write("shadow-only.cmd", "@echo off\r\necho shadow 1.0.0\r\n");
		await writeFile(
			path.join(binDir, "fake-claude.cmd"),
			"@echo off\r\necho claude 2.0.0\r\n",
			"utf8",
		);
		process.env.PATH = `${binDir}${path.delimiter}${prevPath ?? ""}`;

		const resolved = await resolveWindowsExecutable("fake-claude", repo.path);
		assert.equal(
			path.normalize(resolved).toLowerCase(),
			path.normalize(path.join(binDir, "fake-claude.cmd")).toLowerCase(),
		);

		const toolOut = await runTool({
			command: "fake-claude",
			args: ["--version"],
			cwd: repo.path,
		});
		assert.match(toolOut.stdout, /2\.0\.0/);
		assert.doesNotMatch(toolOut.stdout, /9\.9\.9/);

		await assert.rejects(resolveWindowsExecutable("shadow-only", repo.path), {
			code: "ENOENT",
		});
		assert.equal(await executableExists("shadow-only", repo.path), false);
		assert.equal(await executableExists("./shadow-only", repo.path), true);

		const explicit = await resolveWindowsExecutable("./shadow-only", repo.path);
		assert.equal(
			path.normalize(explicit).toLowerCase(),
			path.normalize(path.join(repo.path, "shadow-only.cmd")).toLowerCase(),
		);
	} finally {
		if (prevPath === undefined) delete process.env.PATH;
		else process.env.PATH = prevPath;
		await rm(binDir, { recursive: true, force: true });
		await repo.cleanup();
	}
});
