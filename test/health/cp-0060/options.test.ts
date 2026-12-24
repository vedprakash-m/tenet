import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { boardCommand } from "../../../dist/commands/board.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const at = "2026-12-08T12:00:00Z";
const origin = "2026-10-20T12:00:00Z";

function context(cwd: string, options: Record<string, string | boolean> = {}) {
	return { args: [], options: { "--durability": true, ...options }, cwd, json: true, quiet: false, verbose: false,
		offline: false, stdin: process.stdin, stdout: { write: () => undefined }, stderr: { write: () => undefined },
		now: () => new Date(at) };
}

test("CP0060-REBUILD: project-defined paths replace hard-coded src and test paths", async (t) => {
	const repo = await tmpRepo("durability-project-paths");
	t.after(repo.cleanup);
	await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nlevel: observe\nareas: {library: {paths: [\"lib/**\"]}}\n");
	await repo.write("lib/a.ts", "one\ntwo\n"); await repo.write("src/a.ts", "ignored\n");
	repo.git(["add", "."]);
	assert.equal(spawnSync("git", ["commit", "-qm", "base"], { cwd: repo.path, env: { ...process.env,
		GIT_AUTHOR_DATE: origin, GIT_COMMITTER_DATE: origin } }).status, 0);
	const result = await boardCommand.run(context(repo.path));
	assert.ok(result && typeof result === "object" && "result" in result);
	const value = result.result as { cohorts: Array<{ eligible_lines: number }>; message?: string };
	assert.equal(value.cohorts[0]?.eligible_lines, 2);
	assert.equal(value.message, undefined);
});

test("CP0060-REBUILD: no project paths matched is explicit", async (t) => {
	const repo = await tmpRepo("durability-unmatched-paths");
	t.after(repo.cleanup);
	await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nlevel: observe\nareas: {docs: {paths: [\"docs/**\"]}}\n");
	await repo.write("src/a.ts", "one\n"); repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
	const result = await boardCommand.run(context(repo.path));
	assert.ok(result && typeof result === "object" && "result" in result);
	const value = result.result as { cohorts: unknown[]; message?: string };
	assert.deepEqual(value.cohorts, []);
	assert.match(value.message ?? "", /no paths matched/i);
});

test("CP0060-REBUILD: durability refuses incompatible board flags before network", async (t) => {
	const repo = await tmpRepo("durability-conflicting-flags");
	t.after(repo.cleanup);
	for (const flag of ["--fetch", "--all", "--since", "--open"]) {
		const value = flag === "--since" ? "HEAD" : true;
		await assert.rejects(boardCommand.run(context(repo.path, { [flag]: value })), (error: { code?: string; message?: string }) =>
			error.code === "TN-USAGE-BOARD" && /--durability/.test(error.message ?? ""));
	}
	assert.equal(boardCommand.network?.({ "--durability": true, "--fetch": true }), false);
});

test("CP0060-REBUILD: ordinary Git readers may fetch from a partial clone and the offline environment may not", async (t) => {
	const { git, gitEnvironment } = await import("../../../dist/core/git.js");
	const repo = await tmpRepo("durability-partial-clone");
	t.after(repo.cleanup);
	await repo.write("tenet.yaml", "level: protect\n");
	repo.git(["add", "."]);
	repo.git(["commit", "--quiet", "-m", "policy"]);
	repo.git(["config", "uploadpack.allowFilter", "true"]);
	repo.git(["config", "uploadpack.allowAnySHA1InWant", "true"]);
	const clone = `${repo.path}-partial`;
	t.after(() => rm(clone, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
	await git(["clone", "--quiet", "--no-checkout", "--filter=blob:none", pathToFileURL(repo.path).href, clone], {});
	await assert.rejects(git(["show", "HEAD:tenet.yaml"], { cwd: clone, env: gitEnvironment() }));
	assert.equal(await git(["show", "HEAD:tenet.yaml"], { cwd: clone }), "level: protect\n");
});

test("CP0060-REBUILD: the offline Git environment forces lazy fetch off", async () => {
	const module = await import("../../../dist/core/git.js");
	assert.equal((module as typeof module & { gitEnvironment: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv }).gitEnvironment({ GIT_NO_LAZY_FETCH: "0" }).GIT_NO_LAZY_FETCH, "1");
});
