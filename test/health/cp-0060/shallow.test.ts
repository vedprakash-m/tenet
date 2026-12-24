import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { durabilityView, reduceDurability } from "../../../dist/verify/durability.js";
import { readDurabilityHistory } from "../../../dist/verify/durability-history.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const at = "2026-12-08T12:00:00Z";

test("CP0060-REBUILD: a shallow boundary never invents eligible origins", async (t) => {
	const repo = await tmpRepo("durability-shallow");
	t.after(repo.cleanup);
	const commit = (date: string, message: string) => {
		repo.git(["add", "."]);
		assert.equal(spawnSync("git", ["commit", "-qm", message], { cwd: repo.path, env: { ...process.env,
			GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }).status, 0);
	};
	await repo.write("src/unchanged.ts", "old\n");
	commit("2026-09-01T12:00:00Z", "old");
	repo.git(["checkout", "-qb", "feature"]);
	await repo.write("src/feature.ts", "new\n");
	commit("2026-10-20T12:00:00Z", "feature");
	repo.git(["checkout", "-q", "-"]);
	assert.equal(spawnSync("git", ["merge", "--no-ff", "-qm", "merge", "feature"], { cwd: repo.path, env: { ...process.env,
		GIT_AUTHOR_DATE: "2026-10-21T12:00:00Z", GIT_COMMITTER_DATE: "2026-10-21T12:00:00Z" } }).status, 0);
	const head = repo.git(["rev-parse", "HEAD"]).trim();
	const full = durabilityView(reduceDurability(await readDurabilityHistory({ cwd: repo.path }), [], [], at), at);
	assert.equal(full.cohorts.reduce((sum, cohort) => sum + (cohort.eligible_lines ?? 0), 0), 1);
	const clone = path.join(repo.path, "shallow");
	assert.equal(spawnSync("git", ["clone", "--quiet", "--depth=1", pathToFileURL(repo.path).href, clone], { cwd: repo.path }).status, 0);
	const state = await readDurabilityHistory({ cwd: clone });
	const shallow = durabilityView(reduceDurability(state, [], [], at), at);
	assert.equal(shallow.status, "incomplete");
	assert.equal(shallow.cohorts.reduce((sum, cohort) => sum + (cohort.eligible_lines ?? 0), 0), 0);
	assert.deepEqual(shallow.gaps, [{ from_commit: null, to_commit: head, path: null, reason: "lineage-unavailable", uncertain_lines: null }]);
});
