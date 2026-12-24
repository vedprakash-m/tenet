import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { boardCommand } from "../../../dist/commands/board.js";
import { trimDurabilityLineage } from "../../../dist/verify/durability.js";
import { readDurabilityHistory } from "../../../dist/verify/durability-history.js";
import { tmpRepo, type TemporaryRepository } from "../../helpers/tmpRepo.ts";

const at = "2026-12-08T12:00:00Z";
const old = "2026-10-15T12:00:00Z";
const changed = "2026-10-20T12:00:00Z";
const file = "src/a.ts";

function commit(repo: TemporaryRepository, date: string, message: string) {
	repo.git(["add", "."]);
	assert.equal(spawnSync("git", ["commit", "-qm", message], { cwd: repo.path, env: { ...process.env,
		GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }).status, 0);
	return repo.git(["rev-parse", "HEAD"]).trim();
}

async function board(repo: TemporaryRepository) {
	const result = await boardCommand.run({ args: [], options: { "--durability": true }, cwd: repo.path, json: true, quiet: false,
		verbose: false, offline: false, stdin: process.stdin, stdout: { write: () => undefined }, stderr: { write: () => undefined },
		now: () => new Date(at) });
	assert.ok(result && typeof result === "object" && "result" in result);
	return result.result as { status: string; complete: boolean; cohorts: Array<{ eligible_lines: number; rewritten_lines: number; uncertain_lines: number }>; gaps: unknown[] };
}

async function fixture(t: import("node:test").TestContext) {
	const repo = await tmpRepo("durability-rebuild");
	t.after(repo.cleanup);
	await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nlevel: observe\nareas: {source: {paths: [\"src/**\", \"test/**\"]}}\n");
	await repo.write(file, Array.from({ length: 10 }, (_, index) => `line-${index + 1}`).join("\n") + "\n");
	const sha = commit(repo, old, "origin");
	return { repo, sha, cache: path.join(repo.path, ".tenet", "durability-state.json") };
}

test("CP0060-REBUILD: a later commit recounts rewrites from full Git history after trimming", async (t) => {
	const { repo, cache } = await fixture(t);
	await board(repo);
	await assert.rejects(readFile(cache), { code: "ENOENT" });
	assert.equal(trimDurabilityLineage(await readDurabilityHistory({ cwd: repo.path, paths: ["src/**", "test/**"] }), at).open_lines[file], undefined);
	await repo.write(file, Array.from({ length: 8 }, (_, index) => `line-${index + 3}`).join("\n") + "\n");
	commit(repo, changed, "rewrite");
	const warm = await board(repo);
	const cold = await board(repo);
	assert.deepEqual(warm, cold);
	assert.deepEqual(warm.cohorts, [{ agent_definition: null, work_type: null, eligible_lines: 10, rewritten_lines: 2, reverted_lines: 0, uncertain_lines: 10 }]);
	assert.deepEqual(warm.gaps, []);
});

test("CP0060-REBUILD: a rewritten non-ancestor history never carries old origins", async (t) => {
	const { repo, sha, cache } = await fixture(t);
	await board(repo);
	const blob = repo.git(["hash-object", "-w", "--stdin"], "replacement\n").trim();
	const tree = repo.git(["mktree"], `100644 blob ${blob}\treplacement.txt\n`).trim();
	const replacement = spawnSync("git", ["commit-tree", tree, "-m", "rewritten history"], { cwd: repo.path, encoding: "utf8",
		env: { ...process.env, GIT_AUTHOR_DATE: "2026-12-01T12:00:00Z", GIT_COMMITTER_DATE: "2026-12-01T12:00:00Z" } });
	assert.equal(replacement.status, 0, replacement.stderr);
	const rewritten = replacement.stdout.trim();
	repo.git(["update-ref", "HEAD", rewritten]);
	const value = await board(repo);
	assert.equal(value.cohorts.length, 0);
	assert.deepEqual(value.gaps, []);
	await assert.rejects(readFile(cache), { code: "ENOENT" });
	assert.equal((await readDurabilityHistory({ cwd: repo.path, paths: ["src/**", "test/**"] })).commits[sha], undefined);
});

test("CP0060-REBUILD: same head with another branch or policy cannot reuse a stored count", async (t) => {
	const { repo, sha, cache } = await fixture(t);
	await board(repo);
	const saved = await readDurabilityHistory({ cwd: repo.path, paths: ["src/**", "test/**"] });
	saved.as_of = at;
	saved.commits[sha].added_lines = 99;
	await repo.write(".tenet/durability-state.json", JSON.stringify(saved));
	repo.git(["branch", "other"]);
	repo.git(["symbolic-ref", "HEAD", "refs/heads/other"]);
	assert.equal((await board(repo)).cohorts[0]?.eligible_lines, 10);
	await repo.write(".tenet/durability-state.json", JSON.stringify(saved));
	await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nlevel: protect\nareas: {source: {paths: [\"src/**\", \"test/**\"]}}\n");
	assert.equal((await board(repo)).cohorts[0]?.eligible_lines, 10);
});

test("CP0060-REBUILD: unreadable and old stored views are ignored and left untouched", async (t) => {
	const { repo, sha, cache } = await fixture(t);
	await board(repo);
	const valid = { ...await readDurabilityHistory({ cwd: repo.path, paths: ["src/**", "test/**"] }), as_of: at };
	for (const raw of ["{broken", JSON.stringify({ ...valid, schema_version: 0 }), JSON.stringify({ ...valid, schema_version: 2 }), JSON.stringify({ ...valid, commits: null })]) {
		await repo.write(".tenet/durability-state.json", raw);
		const value = await board(repo);
		assert.equal(value.cohorts[0]?.eligible_lines, 10);
		assert.equal(await readFile(cache, "utf8"), raw);
		assert.equal((await readDurabilityHistory({ cwd: repo.path, paths: ["src/**", "test/**"] })).commits[sha]?.added_lines, 10);
	}
});

test("CP0060-REBUILD: durability is advisory and requests no network", async (t) => {
	const { repo } = await fixture(t);
	assert.equal(boardCommand.network?.({ "--durability": true }), false);
	const result = await boardCommand.run({ args: [], options: { "--durability": true }, cwd: repo.path, json: true, quiet: false,
		verbose: false, offline: false, stdin: process.stdin, stdout: { write: () => undefined }, stderr: { write: () => undefined },
		now: () => new Date(at) });
	assert.ok(result && typeof result === "object" && "result" in result);
	assert.equal("findings" in result, false);
	assert.equal("exitCode" in result, false);
});
