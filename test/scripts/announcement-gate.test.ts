import assert from "node:assert/strict";
import test from "node:test";
import { classify, report } from "../../scripts/announcement-gate.mjs";
import { tmpRepo } from "../helpers/tmpRepo.ts";

test("announcement gate requires a kernel endpoint, satisfied claims and a time", () => {
	assert.deepEqual(classify(1, [{ id: "CP-0001", lane: "careful" }], null), {
		status: "missing", lane: "careful",
		missing: ["work outcome", "checked/integrated endpoint", "claims satisfied", "verification time"],
	});

	assert.deepEqual(classify(1, [], { lane: "quick", endpoint: "checked", all_claims_satisfied: true, verified_at: "2026-12-15T00:00:00Z" }), {
		status: "verified", lane: "quick", missing: [],
	});
	assert.deepEqual(classify(1, [], { lane: "careful", endpoint: "integrated", all_claims_satisfied: false, verified_at: "2026-12-15T00:00:00Z" }), {
		status: "missing", lane: "careful", missing: ["claims satisfied"],
	});
	assert.equal(classify(1, [], { lane: "deep", endpoint: "checked" }).status, "out-of-scope");
});

test("announcement gate never falls back to an outcome after as-of", async (t) => {
	const repo = await tmpRepo("announcement-asof");
	t.after(() => repo.cleanup());
	await repo.write("README.md", "base\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "base"]);
	repo.git(["branch", "-M", "main"]);
	repo.git(["checkout", "-b", "feature"]);
	await repo.write("feature.md", "feature\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "feature"]);
	repo.git(["checkout", "main"]);
	repo.git(["merge", "--no-ff", "feature", "-m", "Merge pull request #1 from test/feature"]);
	repo.git(["checkout", "--orphan", "records"]);
	repo.git(["rm", "-rf", "."]);
	await repo.write("board/board.json", `${JSON.stringify({
		schema_version: 1,
		work_outcomes: [{
			work: "pr-1", pr: 1, lane: "quick", endpoint: "checked",
			all_claims_satisfied: true, verified_at: "2026-12-20T00:00:00Z",
		}],
	})}\n`);
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "records"]);
	repo.git(["update-ref", "refs/tenet/records", "HEAD"]);
	repo.git(["checkout", "main"]);
	const before = report(repo.path, "main", "refs/tenet/records", "2026-12-19T00:00:00Z", null);
	const after = report(repo.path, "main", "refs/tenet/records", "2026-12-21T00:00:00Z", null);
	assert.equal(before.rows[0]?.status, "missing");
	assert.equal(after.rows[0]?.status, "verified");
});

test("announcement gate finds squash and rebase outcomes at their recorded one-parent commits", async (t) => {
	const repo = await tmpRepo("announcement-one-parent");
	t.after(() => repo.cleanup());
	await repo.write("README.md", "base\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "base"]);
	repo.git(["branch", "-M", "main"]);
	const commits = [];
	for (const [name, subject] of [["squash", "Squashed work (#10)"], ["rebase", "Rebased work"]]) {
		await repo.write(`${name}.md`, `${name}\n`);
		repo.git(["add", "."]);
		repo.git(["commit", "-m", subject]);
		commits.push(repo.git(["rev-parse", "HEAD"]).trim());
	}
	await repo.write("unrelated.md", "unrelated\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "Unassociated revision (#12)"]);
	repo.git(["checkout", "--orphan", "records"]);
	repo.git(["rm", "-rf", "."]);
	const work_outcomes = [10, 11, 12].map((pr, index) => ({
		work: `pr-${pr}`, pr, lane: "quick", endpoint: "integrated", signed: index === 0,
		claims: { all_satisfied: true, unsatisfied: [] }, verified_at: "2026-12-20T00:00:00Z",
		tested_commit: commits[index] ?? "a".repeat(40),
	}));
	await repo.write("board/board.json", JSON.stringify({ schema_version: 1, work_outcomes }));
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "records"]);
	repo.git(["update-ref", "refs/tenet/records", "HEAD"]);
	const result = report(repo.path, "main", "refs/tenet/records", "2026-12-21T00:00:00Z", null);
	assert.deepEqual(result.rows.map(({ pr, status, signature }) => [pr, status, signature]), [
		[12, "missing", null], [11, "verified", "unsigned"], [10, "verified", "signed"],
	]);
	assert.equal(result.counts.unsigned, 1);
});

test("announcement gate prefers a merge over a later subject marker for the same PR", async (t) => {
	const repo = await tmpRepo("announcement-merge-precedence");
	t.after(() => repo.cleanup());
	await repo.write("README.md", "base\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "base"]);
	repo.git(["branch", "-M", "main"]);
	repo.git(["checkout", "-b", "feature"]);
	await repo.write("feature.md", "feature\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "feature"]);
	repo.git(["checkout", "main"]);
	repo.git(["merge", "--no-ff", "feature", "-m", "Merge pull request #10 from test/feature", "-m", "Actual merged change"]);
	const merge = repo.git(["rev-parse", "HEAD"]).trim();
	await repo.write("followup.md", "followup\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "Follow up on the report (#10)"]);
	repo.git(["checkout", "--orphan", "records"]);
	repo.git(["rm", "-rf", "."]);
	await repo.write("board/board.json", JSON.stringify({
	  schema_version: 1,
	  work_outcomes: [{
	    work: "pr-10", pr: 10, lane: "quick", endpoint: "integrated", signed: true,
	    claims: { all_satisfied: true, unsatisfied: [] }, verified_at: "2026-12-20T00:00:00Z",
	    tested_commit: merge,
	  }],
	}));
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "records"]);
	repo.git(["update-ref", "refs/tenet/records", "HEAD"]);
	const result = report(repo.path, "main", "refs/tenet/records", "2026-12-21T00:00:00Z", null);
	assert.deepEqual(result.rows.map(({ pr, commit, title, status, signature }) => [pr, commit, title, status, signature]), [
	  [10, merge, "Actual merged change", "verified", "signed"],
	]);
});

test("announcement gate prefers a record-bound commit over a later subject marker", async (t) => {
	const repo = await tmpRepo("announcement-bound-precedence");
	t.after(() => repo.cleanup());
	await repo.write("README.md", "base\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "base"]);
	repo.git(["branch", "-M", "main"]);
	await repo.write("change.md", "change\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "Recorded change without a PR marker"]);
	const recorded = repo.git(["rev-parse", "HEAD"]).trim();
	await repo.write("followup.md", "followup\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "Follow up on the report (#11)"]);
	repo.git(["checkout", "--orphan", "records"]);
	repo.git(["rm", "-rf", "."]);
	await repo.write("board/board.json", JSON.stringify({
	  schema_version: 1,
	  work_outcomes: [{
	    work: "pr-11", pr: 11, lane: "quick", endpoint: "integrated", signed: false,
	    claims: { all_satisfied: true, unsatisfied: [] }, verified_at: "2026-12-20T00:00:00Z",
	    tested_commit: recorded,
	  }],
	}));
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "records"]);
	repo.git(["update-ref", "refs/tenet/records", "HEAD"]);
	const result = report(repo.path, "main", "refs/tenet/records", "2026-12-21T00:00:00Z", 1);
	assert.deepEqual(result.rows.map(({ pr, commit, title, status, signature }) => [pr, commit, title, status, signature]), [
	  [11, recorded, "Recorded change without a PR marker", "verified", "unsigned"],
	]);
});
