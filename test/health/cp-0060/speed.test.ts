import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { durabilityView, reduceDurability } from "../../../dist/verify/durability.js";
import { readDurabilityHistory, readDurabilityHistorySlow } from "../../../dist/verify/durability-history.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const at = "2026-12-08T12:00:00Z";

test("CP0060-REBUILD: horizon skipping matches the slow full oracle and keeps late evidence", async (t) => {
	const repo = await tmpRepo("durability-speed");
	t.after(repo.cleanup);
	const commit = (date: string, message: string) => {
		repo.git(["add", "."]);
		assert.equal(spawnSync("git", ["commit", "-qm", message], { cwd: repo.path, env: { ...process.env,
			GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }).status, 0);
		return repo.git(["rev-parse", "HEAD"]).trim();
	};
	await repo.write("src/old.ts", "old\n");
	const old = commit("2026-09-01T12:00:00Z", "old");
	await repo.write("src/new.ts", "one\ntwo\n");
	const recent = commit("2026-10-20T12:00:00Z", "recent");
	await repo.write("src/new.ts", "one\nchanged\n");
	commit("2026-10-21T12:00:00Z", "rewrite");
	const slow = await readDurabilityHistorySlow({ cwd: repo.path });
	const fast = await readDurabilityHistory({ cwd: repo.path, asOf: at });
	assert.equal(fast.commits[old], undefined);
	assert.equal(fast.commits[recent]?.added_lines, 2);
	assert.deepEqual(durabilityView(reduceDurability(fast, [], [], at), at), durabilityView(reduceDurability(slow, [], [], at), at));
	const evidence = [{ commit: old, work_id: "CP-0001", integrated_at: "2026-11-01T12:00:00Z", revision: "r1", accepted: true }];
	const late = await readDurabilityHistory({ cwd: repo.path, asOf: at, evidenceCommits: [old] });
	assert.equal(late.commits[old]?.added_lines, 1);
	assert.deepEqual(durabilityView(reduceDurability(late, evidence, [], at), at), durabilityView(reduceDurability(slow, evidence, [], at), at));
});

test("CP0060-REBUILD: streaming rename and revert match the slow oracle", async (t) => {
	const repo = await tmpRepo("durability-speed-rename");
	t.after(repo.cleanup);
	const commit = (date: string, message: string) => {
		repo.git(["add", "."]);
		assert.equal(spawnSync("git", ["commit", "-qm", message], { cwd: repo.path, env: { ...process.env,
			GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }).status, 0);
		return repo.git(["rev-parse", "HEAD"]).trim();
	};
	await repo.write("src/a.ts", "one\ntwo\n");
	commit("2026-10-19T12:00:00Z", "base");
	await repo.write("src/a.ts", "one\nthree\n");
	const origin = commit("2026-10-20T12:00:00Z", "change");
	repo.git(["mv", "src/a.ts", "src/b.ts"]);
	commit("2026-10-21T12:00:00Z", "rename");
	await repo.write("src/b.ts", "one\ntwo\n");
	commit("2026-10-22T12:00:00Z", `This reverts commit ${origin}.`);
	const slow = await readDurabilityHistorySlow({ cwd: repo.path });
	const fast = await readDurabilityHistory({ cwd: repo.path, asOf: at });
	assert.deepEqual(fast.outcomes, slow.outcomes);
	assert.deepEqual(durabilityView(reduceDurability(fast, [], [], at), at), durabilityView(reduceDurability(slow, [], [], at), at));
});

test("CP0060-REBUILD: backward clocks keep the selected first-parent span contiguous", async (t) => {
	const repo = await tmpRepo("durability-backward-clock");
	t.after(repo.cleanup);
	const commit = (date: string, message: string) => {
		repo.git(["add", "."]);
		assert.equal(spawnSync("git", ["commit", "-qm", message], { cwd: repo.path, env: { ...process.env,
			GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }).status, 0);
		return repo.git(["rev-parse", "HEAD"]).trim();
	};
	await repo.write("src/a.ts", "one\ntwo\nthree\n");
	const origin = commit("2026-10-10T12:00:00Z", "origin");
	await repo.write("src/a.ts", "one\nchanged-two\nthree\n");
	const middle = commit("2026-10-05T12:00:00Z", "backward middle");
	await repo.write("src/a.ts", "one\nchanged-two\nchanged-three\n");
	commit("2026-10-18T12:00:00Z", "successor");
	const slow = await readDurabilityHistorySlow({ cwd: repo.path });
	const fast = await readDurabilityHistory({ cwd: repo.path, asOf: at });
	assert.equal(fast.commits[origin]?.added_lines, 3);
	assert.equal(fast.commits[middle] !== undefined, true);
	assert.deepEqual(fast.gaps, []);
	assert.deepEqual(durabilityView(reduceDurability(fast, [], [], at), at), durabilityView(reduceDurability(slow, [], [], at), at));
	assert.equal(fast.outcomes.some((item) => item.changed_in === middle), true);
	assert.equal(durabilityView(reduceDurability(fast, [], [], at), at).cohorts[0]?.rewritten_lines, 2);
});
