import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { advanceDurability, durabilityFixture, durabilityView, reduceDurability } from "../../../dist/verify/durability.js";
import { durabilityInputs } from "../../../dist/verify/durability-history.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const at = "2026-12-08T12:00:00Z";
const origin = "2026-10-20T12:00:00Z";
const arrival = "2026-11-01T12:00:00Z";
const sha = "a".repeat(40);
const file = "src/a.ts";

test("CP0060-REBUILD: fixture arrival is not integration time and discloses a gap", () => {
	const value = durabilityFixture({ as_of: at, cohorts: [{ origin_commit: sha, work_id: "CP-0001",
		agent_definition: "builder", work_type: "fix", integrated_at: null, late_receipt_at: arrival,
		open_lines: [{ line: 1, origin_commit: sha, integrated_at: null }] }] });
	assert.equal(value.status, "incomplete");
	assert.equal(value.uncertain_lines, 1);
	assert.equal(value.cohort_count, 0);
});

test("CP0060-REBUILD: a known integration time wins over a later arrival in the fixture", () => {
	const value = durabilityFixture({ as_of: at, cohorts: [{ origin_commit: sha, work_id: "CP-0001",
		agent_definition: "builder", work_type: "fix", integrated_at: origin, late_receipt_at: "2026-12-08T12:00:00Z",
		open_lines: [{ line: 1, origin_commit: sha, integrated_at: origin }] }] });
	assert.equal(value.status, "holding");
	assert.equal(value.uncertain_lines, 0);
	assert.equal(value.cohort_count, 1);
});

test("CP0060-REBUILD: accepted product records with only arrival time disclose unavailable integration", async (t) => {
	const repo = await tmpRepo("durability-arrival");
	t.after(repo.cleanup);
	await repo.write(file, "one\n"); repo.git(["add", "."]);
	assert.equal(spawnSync("git", ["commit", "-qm", "origin"], { cwd: repo.path, env: { ...process.env,
		GIT_AUTHOR_DATE: origin, GIT_COMMITTER_DATE: origin } }).status, 0);
	const commit = repo.git(["rev-parse", "HEAD"]).trim();
	const creation = "01JDF000000000000000000098";
	const integration = "01JDF000000000000000000099";
	const events = [
		{ id: creation, prev: [], type: "work.created", work: "CP-0001", data: { station: "build" } },
		{ id: integration, prev: [creation], type: "work.integrated", work: "CP-0001", time: arrival,
			data: { commit, accepted: true } },
	];
	const blob = (value: unknown) => repo.git(["hash-object", "-w", "--stdin"], JSON.stringify(value)).trim();
	const tree = (entries: Array<[string, string, string, string]>) =>
		repo.git(["mktree"], entries.map(([mode, kind, object, name]) => `${mode} ${kind} ${object}\t${name}`).join("\n") + "\n").trim();
	const eventTree = tree(events.map((event) => ["100644", "blob", blob(event), `${event.id}.json`]));
	const work = tree([["040000", "tree", eventTree, "events"]]);
	const works = tree([["040000", "tree", work, "CP-0001"]]);
	const root = tree([["040000", "tree", works, "works"]]);
	repo.git(["update-ref", "refs/tenet/records", repo.git(["commit-tree", root, "-m", "records"]).trim()]);
	const inputs = await durabilityInputs(repo.path);
	assert.equal(inputs.integrations.length, 1);
	assert.equal(inputs.integrations[0]?.integrated_at, null);
	const state = advanceDurability(null, [{ commit, parent: null, integrated_at: origin, paths: { [file]: { current: "one\n" } } }]);
	const value = reduceDurability(state, inputs.integrations, [], at);
	assert.equal(durabilityView(value, at).status, "incomplete");
	assert.deepEqual(value.gaps, [{ from_commit: commit, to_commit: commit, path: null, reason: "lineage-unavailable", uncertain_lines: 1 }]);
	assert.equal(value.cohorts.reduce((sum, cohort) => sum + (cohort.eligible_lines ?? 0), 0), 0);
});
