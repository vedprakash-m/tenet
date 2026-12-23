import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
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

async function fixture(t: { after: (cleanup: () => Promise<void>) => void }) {
	const repo = await tmpRepo("first-start-real");
	t.after(repo.cleanup);
	await cp(path.resolve("kit"), path.join(repo.path, "kit"), { recursive: true });
	await repo.write("tenet.yaml", "standard: 0.4.1\nkit_path: kit\nlevel: observe\npaths: {records: tenet}\nchecks: {}\n");
	await repo.write(".gitignore", ".tenet/\n");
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
