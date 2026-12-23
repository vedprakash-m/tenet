import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import test from "node:test";

import { tmpRepo } from "../helpers/tmpRepo.ts";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], {
	cwd: process.cwd(), encoding: "utf8", shell: process.platform === "win32",
});
assert.equal(build.status, 0, build.stdout + build.stderr);
const { loadCoreApi, start } = await import("../../runner/dist/index.js");
const { RunnerError } = await import("../../runner/dist/errors.js");

const sink = () => new Writable({ write(_chunk, _encoding, done) { done(); } });
const streams = (cwd: string) => ({ cwd, stdin: process.stdin, stdout: sink(), now: () => new Date() });

async function fixture(t: { after: (cleanup: () => Promise<void>) => void }, initialFiles: Record<string, string> = {}) {
	const repo = await tmpRepo("first-start-real");
	t.after(repo.cleanup);
	await cp(path.resolve("kit"), path.join(repo.path, "kit"), { recursive: true });
	await repo.write("tenet.yaml", "standard: 0.4.1\nkit_path: kit\nlevel: observe\npaths: {records: tenet}\nchecks: {}\n");
	await repo.write(".gitignore", ".tenet/\n");
	for (const [filename, contents] of Object.entries(initialFiles)) await repo.write(filename, contents);
	repo.git(["add", "."]);
	repo.git(["commit", "-qm", "initial"]);
	repo.git(["branch", "-m", "main"]);
	const external = await mkdtemp(path.join(os.tmpdir(), "tenet-first-start-"));
	t.after(() => rm(external, { recursive: true, force: true }));
	const remote = path.join(external, "origin.git");
	assert.equal(spawnSync("git", ["init", "--bare", remote], { encoding: "utf8" }).status, 0);
	assert.equal(spawnSync("git", [`--git-dir=${remote}`, "symbolic-ref", "HEAD", "refs/heads/main"], { encoding: "utf8" }).status, 0);
	repo.git(["remote", "add", "origin", remote]);
	repo.git(["push", "origin", "main"]);
	repo.git(["remote", "set-head", "origin", "main"]);
	const marker = path.join(external, "agent-launched");
	const host = path.join(external, "host.mjs");
	await writeFile(host, `import { writeFile } from "node:fs/promises";\nawait writeFile(${JSON.stringify(marker)}, "launched");\nconsole.log(JSON.stringify({outputs: []}));\n`);
	await repo.write(".tenet/runner.yaml", JSON.stringify({
		schema_version: 1, default_adapter: "command",
		adapters: { command: { argv: [process.execPath, host, "{card}", "{skill}", "{assignment}"] } },
	}));
	const core = await loadCoreApi();
	const created = await core.workNew({
		...streams(repo.path), title: "First real assignment", type: "feature", work_type: "feature", lane: "careful", base: "main",
	});
	assert.ok(created.work?.alias);
	assert.ok(created.branch);
	repo.git(["add", "tenet"]);
	repo.git(["commit", "-qm", "packet"]);
	repo.git(["push", "origin", created.branch]);
	repo.git(["switch", "main"]);
	return { repo, core, work: created.work.alias, marker };
}

async function launched(marker: string): Promise<void> {
	const deadline = Date.now() + 5_000;
	while (true) {
		try {
			await stat(marker);
			throw new RunnerError("TN-TEST-LAUNCHED", "Agent launched", { exitCode: 1 });
		} catch (error) {
			if (error instanceof RunnerError) throw error;
			if ((error as NodeJS.ErrnoException).code !== "ENOENT" || Date.now() >= deadline) throw error;
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
	}
}

test("first careful start launches the agent with the real core assignment", async (t) => {
	const { repo, core, work, marker } = await fixture(t);
	const errors: Array<{ code: string; message: string }> = [];
	const result = await start({
		cwd: repo.path, adapter: "command", works: [work], until: "approval", core,
		beforeHostPoll: () => launched(marker),
		onError: (error) => errors.push(error),
	});
	assert.equal(result.works[0]?.code, "TN-TEST-LAUNCHED", JSON.stringify(errors));
	assert.equal(await readFile(marker, "utf8"), "launched");
	const assignment = path.join(repo.path, ".tenet", "runs", work, "worktree", ".tenet", "runs", work, "assignments", "define-shape-1.json");
	assert.equal(JSON.parse(await readFile(assignment, "utf8")).work, work);
});

for (const filename of [
	".tenet/runs/CP-0001/assignments/unexpected.json",
	".tenet/runs/CP-OTHER/assignments/define-shape-1.json",
]) {
	test(`real assign still refuses another new .tenet file: ${filename}`, async (t) => {
		const { repo, core, work, marker } = await fixture(t);
		const wrapped = {
			...core,
			async workAssign(input: Parameters<typeof core.workAssign>[0]) {
				const result = await core.workAssign(input);
				const target = path.join(input.cwd, ...filename.split("/"));
				await mkdir(path.dirname(target), { recursive: true });
				await writeFile(target, "unexpected");
				return result;
			},
		};
		const errors: Array<{ code: string; message: string }> = [];
		const result = await start({
			cwd: repo.path, adapter: "command", works: [work], until: "approval", core: wrapped,
			beforeHostPoll: () => launched(marker),
			onError: (error) => errors.push(error),
		});
		assert.equal(result.works[0]?.code, "TN-RUNNER-CONFIG", JSON.stringify(errors));
		assert.match(errors[0]?.message ?? "", /non-packet path/);
		await assert.rejects(stat(marker), /ENOENT/);
	});
}

test("real assign refuses a companion receipt with another assignment digest", async (t) => {
	const { repo, core, work, marker } = await fixture(t);
	const wrapped = {
		...core,
		async workAssign(input: Parameters<typeof core.workAssign>[0]) {
			const result = await core.workAssign(input);
			const receipt = path.join(input.cwd, result.path.replace(/\.json$/, ".receipt.json"));
			await writeFile(receipt, JSON.stringify({ assignment_digest: "sha256:wrong" }));
			return result;
		},
	};
	const errors: Array<{ code: string; message: string }> = [];
	const result = await start({
		cwd: repo.path, adapter: "command", works: [work], until: "approval", core: wrapped,
		beforeHostPoll: () => launched(marker),
		onError: (error) => errors.push(error),
	});
	assert.equal(result.works[0]?.code, "TN-RUNNER-CONFIG", JSON.stringify(errors));
	assert.match(errors[0]?.message ?? "", /receipt does not match/);
	await assert.rejects(stat(marker), /ENOENT/);
});

async function assignmentAttack(
	t: { after: (cleanup: () => Promise<void>) => void },
	change: (input: Parameters<Awaited<ReturnType<typeof loadCoreApi>>["workAssign"]>[0], result: Awaited<ReturnType<Awaited<ReturnType<typeof loadCoreApi>>["workAssign"]>>) => Promise<void>,
	initialFiles: Record<string, string> = {},
): Promise<{ code: string | undefined; message: string | undefined }> {
	const { repo, core, work, marker } = await fixture(t, initialFiles);
	const wrapped = {
		...core,
		async workAssign(input: Parameters<typeof core.workAssign>[0]) {
			const result = await core.workAssign(input);
			await change(input, result);
			return result;
		},
	};
	const errors: Array<{ code: string; message: string }> = [];
	const result = await start({
		cwd: repo.path, adapter: "command", works: [work], until: "approval", core: wrapped,
		beforeHostPoll: () => launched(marker),
		onError: (error) => errors.push(error),
	});
	assert.equal(result.works[0]?.code, "TN-RUNNER-CONFIG", JSON.stringify(errors));
	await assert.rejects(stat(marker), /ENOENT/);
	return { code: errors[0]?.code, message: errors[0]?.message };
}

test("real assign refuses forged assignment JSON", async (t) => {
	const result = await assignmentAttack(t, async (input, assignment) => {
		await writeFile(path.join(input.cwd, assignment.path), JSON.stringify({ ...assignment.assignment, card: "forged" }));
	});
	assert.match(result.message ?? "", /does not match the returned assignment digest/);
});

test("real assign refuses garbage assignment bytes", async (t) => {
	const result = await assignmentAttack(t, async (input, assignment) => {
		await writeFile(path.join(input.cwd, assignment.path), "garbage");
	});
	assert.match(result.message ?? "", /malformed/);
});

test("real assign refuses an empty assignment file", async (t) => {
	const result = await assignmentAttack(t, async (input, assignment) => {
		await writeFile(path.join(input.cwd, assignment.path), "");
	});
	assert.match(result.message ?? "", /empty/);
});

test("real assign refuses a receipt with extra fields", async (t) => {
	const result = await assignmentAttack(t, async (input, assignment) => {
		const filename = path.join(input.cwd, assignment.path.replace(/\.json$/, ".receipt.json"));
		const value = JSON.parse(await readFile(filename, "utf8"));
		await writeFile(filename, JSON.stringify({ ...value, extra: true }));
	});
	assert.match(result.message ?? "", /receipt does not match/);
});

test("real assign refuses a linked assignment parent folder", async (t) => {
	const external = await mkdtemp(path.join(os.tmpdir(), "tenet-linked-assignments-"));
	t.after(() => rm(external, { recursive: true, force: true }));
	const result = await assignmentAttack(t, async (input, assignment) => {
		const directory = path.dirname(path.join(input.cwd, assignment.path));
		const target = path.join(external, "assignments");
		await cp(directory, target, { recursive: true });
		await rm(directory, { recursive: true, force: true });
		await symlink(target, directory, process.platform === "win32" ? "junction" : "dir");
	});
	assert.match(result.message ?? "", /linked parent/);
});

test("real assign refuses a deleted assignment file", async (t) => {
	const result = await assignmentAttack(t, async (input, assignment) => {
		await rm(path.join(input.cwd, assignment.path));
	});
	assert.match(result.message ?? "", /missing/);
});

for (const filename of [
	"tenet/vision.md",
	"tenet/ledger/existing.md",
	"tenet/holdout/attack.txt",
	"tenet/evil.txt",
	"tenet/packets/CP-OTHER-test/file.txt",
]) {
	test(`real assign refuses protected or foreign tenet path: ${filename}`, async (t) => {
		const result = await assignmentAttack(t, async (input) => {
			const target = path.join(input.cwd, ...filename.split("/"));
			await mkdir(path.dirname(target), { recursive: true });
			await writeFile(target, "changed");
		}, filename === "tenet/ledger/existing.md" ? { [filename]: "existing\n" } : {});
		assert.match(result.message ?? "", /non-packet path/);
	});
}

test("existing careful start refuses an unknown publication base before launching", async (t) => {
	const { repo, core, work, marker } = await fixture(t);
	repo.git(["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"]);
	const errors: Array<{ code: string; message: string; fix: string }> = [];
	const result = await start({
		cwd: repo.path, adapter: "command", works: [work], until: "approval", core,
		onError: (error) => errors.push({ code: error.code, message: error.message, fix: error.fix }),
	});
	assert.equal(result.works[0]?.code, "TN-USAGE-WORK", JSON.stringify(errors));
	assert.match(errors[0]?.message ?? "", /base branch is unknown/i);
	assert.match(errors[0]?.fix ?? "", /--base <branch>/);
	await assert.rejects(stat(marker), /ENOENT/);
	const explicit = await start({
		cwd: repo.path, adapter: "command", works: [work], until: "approval", base: "main", core,
		beforeHostPoll: () => launched(marker),
	});
	assert.equal(explicit.works[0]?.code, "TN-TEST-LAUNCHED");
	assert.equal(await readFile(marker, "utf8"), "launched");
});

async function acceptanceAttack(
	t: { after: (cleanup: () => Promise<void>) => void },
	change: (input: Parameters<Awaited<ReturnType<typeof loadCoreApi>>["workResult"]>[0]) => Promise<void>,
): Promise<{ code: string | undefined; message: string | undefined }> {
	const { repo, core, work, marker } = await fixture(t);
	const wrapped = {
		...core,
		async workResult(input: Parameters<typeof core.workResult>[0]) {
			const result = await core.workResult(input);
			await change(input);
			return result;
		},
	};
	const errors: Array<{ code: string; message: string }> = [];
	const result = await start({
		cwd: repo.path, adapter: "command", works: [work], until: "approval", core: wrapped,
		onError: (error) => errors.push({ code: error.code, message: error.message }),
	});
	assert.equal(await readFile(marker, "utf8"), "launched");
	assert.equal(result.works[0]?.code, "TN-RUNNER-CONFIG", JSON.stringify(errors));
	return { code: errors[0]?.code, message: errors[0]?.message };
}

test("real result refuses a deleted acceptance journal", async (t) => {
	const result = await acceptanceAttack(t, async (input) => {
		const directory = path.join(input.cwd, ".tenet", "runs", input.work, "journal");
		const [filename] = await readdir(directory);
		assert.ok(filename);
		await rm(path.join(directory, filename));
	});
	assert.match(result.message ?? "", /missing/);
});

test("real result refuses an empty accepted result file", async (t) => {
	const result = await acceptanceAttack(t, async (input) => {
		await writeFile(path.join(input.cwd, ".tenet", "runs", input.work, "results", "define-shape-1.json"), "");
	});
	assert.match(result.message ?? "", /empty/);
});

test("real result refuses a malformed acceptance journal", async (t) => {
	const result = await acceptanceAttack(t, async (input) => {
		const directory = path.join(input.cwd, ".tenet", "runs", input.work, "journal");
		const [filename] = await readdir(directory);
		assert.ok(filename);
		await writeFile(path.join(directory, filename), "garbage");
	});
	assert.match(result.message ?? "", /malformed/);
});

test("real result still refuses another new .tenet file", async (t) => {
	const result = await acceptanceAttack(t, async (input) => {
		await writeFile(path.join(input.cwd, ".tenet", "runs", input.work, "journal", "unexpected.json"), "{}");
	});
	assert.match(result.message ?? "", /non-packet path/);
});

test("real result refuses a linked journal parent folder", async (t) => {
	const external = await mkdtemp(path.join(os.tmpdir(), "tenet-linked-journal-"));
	t.after(() => rm(external, { recursive: true, force: true }));
	const result = await acceptanceAttack(t, async (input) => {
		const directory = path.join(input.cwd, ".tenet", "runs", input.work, "journal");
		const target = path.join(external, "journal");
		await cp(directory, target, { recursive: true });
		await rm(directory, { recursive: true, force: true });
		await symlink(target, directory, process.platform === "win32" ? "junction" : "dir");
	});
	assert.match(result.message ?? "", /linked parent/);
});
