import assert from "node:assert/strict";
import test from "node:test";
import { classify, report } from "../../scripts/announcement-gate.mjs";
import { tmpRepo } from "../helpers/tmpRepo.ts";

async function gateRepo(name: string) {
	const repo = await tmpRepo(name);
	await repo.write("README.md", "base\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "base"]);
	repo.git(["branch", "-M", "main"]);
	return repo;
}

async function gateRecords(repo: Awaited<ReturnType<typeof tmpRepo>>, outcomes: unknown[]) {
	repo.git(["checkout", "--orphan", "records"]);
	repo.git(["rm", "-rf", "."]);
	await repo.write("board/board.json", JSON.stringify({ schema_version: 1, work_outcomes: outcomes }));
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "records"]);
	repo.git(["update-ref", "refs/tenet/records", "HEAD"]);
}

function outcome(pr: number, commit: string, overrides: Record<string, unknown> = {}) {
	return {
		work: `pr-${pr}`, pr, lane: "quick", endpoint: "integrated", signed: true,
		claims: { all_satisfied: true, unsatisfied: [] }, verified_at: "2026-12-20T00:00:00Z",
		tested_commit: commit, ...overrides,
	};
}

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

test("announcement gate does not let an unrecorded merge steal a verified commit", async (t) => {
	const repo = await gateRepo("gate-unrecorded-merge");
	t.after(() => repo.cleanup());
	await repo.write("real.md", "real\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "Real verified change (#10)"]);
	const real = repo.git(["rev-parse", "HEAD"]).trim();
	repo.git(["checkout", "-b", "evil"]);
	await repo.write("evil.md", "evil\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "evil"]);
	repo.git(["checkout", "main"]);
	repo.git(["merge", "--no-ff", "evil", "-m", "Merge pull request #10 from attacker/evil", "-m", "Evil PR"]);
	await gateRecords(repo, [outcome(10, real)]);
	const result = report(repo.path, "main", "refs/tenet/records", "2026-12-23T00:00:00Z", null);
	assert.deepEqual(result.rows.map(({ pr, commit, status }) => [pr, commit, status]), [[10, real, "verified"]]);
});

test("announcement gate rejects conflicting claim satisfaction", () => {
	const failed = outcome(20, "a".repeat(40), {
		all_claims_satisfied: true, claims: { all_satisfied: false, unsatisfied: ["tests-failed"] },
	});
	assert.deepEqual(classify(20, [], failed), { status: "missing", lane: "quick", missing: ["claims satisfied"] });
	assert.deepEqual(classify(20, [], { ...failed, claims: { all_satisfied: true, unsatisfied: ["tests-failed"] } }), {
		status: "missing", lane: "quick", missing: ["claims satisfied"],
	});
});

test("announcement gate ignores future commit bindings when selecting a verified change", async (t) => {
	const repo = await gateRepo("gate-future-binding");
	t.after(() => repo.cleanup());
	await repo.write("real.md", "real\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "Real verified change (#12)"]);
	const real = repo.git(["rev-parse", "HEAD"]).trim();
	await repo.write("future.md", "future\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "Unrelated future change"]);
	const future = repo.git(["rev-parse", "HEAD"]).trim();
	await gateRecords(repo, [
		outcome(12, real),
		outcome(12, future, { verified_at: "2026-12-30T00:00:00Z" }),
	]);
	const result = report(repo.path, "main", "refs/tenet/records", "2026-12-23T00:00:00Z", null);
	assert.deepEqual(result.rows.map(({ pr, commit, status }) => [pr, commit, status]), [[12, real, "verified"]]);
});

test("announcement gate uses a merge commit's own unverified outcome over an older integration", async (t) => {
	const repo = await gateRepo("gate-unverified-merge");
	t.after(() => repo.cleanup());
	repo.git(["checkout", "-b", "feature"]);
	await repo.write("feature.md", "feature\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "feature"]);
	repo.git(["checkout", "main"]);
	repo.git(["merge", "--no-ff", "feature", "-m", "Merge pull request #50 from test/feature", "-m", "Merged change"]);
	const merge = repo.git(["rev-parse", "HEAD"]).trim();
	await gateRecords(repo, [
		outcome(50, "a".repeat(40)),
		outcome(50, merge, { endpoint: "implemented-unverified", claims: { all_satisfied: false, unsatisfied: ["tests-failed"] } }),
	]);
	const result = report(repo.path, "main", "refs/tenet/records", "2026-12-23T00:00:00Z", null);
	assert.deepEqual(result.rows.map(({ pr, commit, status }) => [pr, commit, status]), [[50, merge, "missing"]]);
});

test("announcement gate does not borrow a strict outcome from another commit", async (t) => {
	const repo = await gateRepo("gate-mismatched-commit");
	t.after(() => repo.cleanup());
	repo.git(["checkout", "-b", "feature"]);
	await repo.write("feature.md", "feature\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "feature"]);
	repo.git(["checkout", "main"]);
	repo.git(["merge", "--no-ff", "feature", "-m", "Merge pull request #51 from test/feature", "-m", "Merged change"]);
	const merge = repo.git(["rev-parse", "HEAD"]).trim();
	await gateRecords(repo, [outcome(51, "a".repeat(40))]);
	const result = report(repo.path, "main", "refs/tenet/records", "2026-12-23T00:00:00Z", null);
	assert.deepEqual(result.rows.map(({ pr, commit, status }) => [pr, commit, status]), [[51, merge, "missing"]]);
});

test("announcement gate finds a record-bound nonstandard merge commit", async (t) => {
	const repo = await gateRepo("gate-nonstandard-merge");
	t.after(() => repo.cleanup());
	repo.git(["checkout", "-b", "feature"]);
	await repo.write("feature.md", "feature\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-m", "feature"]);
	repo.git(["checkout", "main"]);
	repo.git(["merge", "--no-ff", "feature", "-m", "Merge branch 'feature' into main"]);
	const merge = repo.git(["rev-parse", "HEAD"]).trim();
	await gateRecords(repo, [outcome(52, merge)]);
	const result = report(repo.path, "main", "refs/tenet/records", "2026-12-23T00:00:00Z", null);
	assert.deepEqual(result.rows.map(({ pr, commit, status }) => [pr, commit, status]), [[52, merge, "verified"]]);
});

test("announcement gate reads a packet's lane, and a folder without a packet names none", async (t) => {
	const repo = await gateRepo("announcement-no-packet");
	t.after(() => repo.cleanup());
	const change = async (pr: number, files: Record<string, string>) => {
		repo.git(["checkout", "-b", `feature-${pr}`]);
		for (const [name, text] of Object.entries(files)) await repo.write(name, text);
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "change"]);
		repo.git(["checkout", "main"]);
		repo.git(["merge", "--no-ff", `feature-${pr}`, "-m", `Merge pull request #${pr} from test/feature-${pr}`]);
	};
	await change(1, { "tenet/packets/CP-0001-whole/packet.yaml": "id: CP-0001\nlane: careful\nendpoint: null\n" });
	await change(2, { "tenet/packets/CP-0002-contract-only/definition.md": "# Contract\n" });
	await gateRecords(repo, []);
	repo.git(["checkout", "main"]);
	const { rows } = report(repo.path, "main", "refs/tenet/records", "2026-12-21T00:00:00Z", null);
	const row = (pr: number) => rows.find((item: { pr: number }) => item.pr === pr);
	assert.equal(row(1)?.lane, "careful");
	assert.equal(row(2)?.lane, null);
	assert.equal(row(2)?.status, "missing");
	assert.ok(row(2)?.missing.includes("lane not identifiable"));
});
