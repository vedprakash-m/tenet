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
