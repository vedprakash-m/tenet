import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { sha256 } from "../../../dist/core/hash.js";
import { validate } from "../../../dist/core/schema.js";
import { decisionRevision } from "../../../dist/verify/decisions.js";
import { anchorRequest, openAtAdoption, readIntegrationAnchor } from "../../../dist/verify/health-anchor.js";
import { GitRecords } from "../../../dist/verify/records.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const repository = "fixture/project";
const floor = JSON.stringify({ schema_version: 1, entries: {} });
const owners = [{ id: "ved", forge_accounts: ["Owner-Account"] }];

type Setup = { level?: string; author?: string; account?: string; kind?: string; strength?: string;
  merged?: boolean; decided?: boolean; block?: Record<string, unknown>; headOwners?: typeof owners };

/** A base commit (the starting point), then a pull request that adds the block and is merged by fast forward. */
async function world(t: TestContext, setup: Setup = {}) {
  const repo = await tmpRepo("cp0063-anchor");
  t.after(repo.cleanup);
  const policy: Record<string, any> = { level: setup.level ?? "protect", owners, health: {} };
  const commit = async (message: string) => {
    repo.git(["add", "."]); repo.git(["commit", "--allow-empty", "-qm", message]);
    return repo.git(["rev-parse", "HEAD"]).trim();
  };
  await repo.write("tenet.yaml", JSON.stringify(policy));
  await repo.write(".tenet/health-baseline.json", floor);
  const base = await commit("base");
  const block = { repository, default_branch: "main", commit: base, sequence: 0,
    health_floor: "sha256:" + sha256(Buffer.from(floor)), approval_pr: 9, ...setup.block };
  policy.health.integration_anchor = block;
  if (setup.headOwners) policy.owners = setup.headOwners;
  await repo.write("tenet.yaml", JSON.stringify(policy));
  const added = await commit("add the anchor");
  const decision = { kind: setup.kind ?? "approve", name: "change-policy", target: "health.integration_anchor", actor: "ved",
    subject: { kind: "commit", digest: decisionRevision(added), base: decisionRevision(base) },
    proof: { strength: setup.strength ?? "forge-verified", via: "review", policy_revision: decisionRevision(base) } };
  const files: Record<string, string> = setup.decided === false ? {} : {
    ["observations/pr-9/" + "1".repeat(64) + ".json"]: JSON.stringify({ kind: "decision-observation",
      data: { repository, pr: 9, observation: { forge_actor: setup.account ?? "owner-account" }, decision } }),
  };
  let asked = 0;
  const read = (head = added) => readIntegrationAnchor({
    cwd: repo.path, head, repository, default_branch: "main",
    policy: async (ref) => JSON.parse(repo.git(["show", `${ref}:tenet.yaml`])),
    records: { read: async () => ({ tip: "1", files: {} }),
      readDecisions: async (pr) => { assert.equal(pr, 9); return { tip: "1", files }; } },
    forge: { getPullRequest: async (number) => {
      asked++;
      return { number, body: "", head: added, base, author: setup.author ?? "someone",
        ...setup.merged === false ? {} : { mergedAt: "2026-12-23T00:00:00Z", mergeCommit: added } };
    } },
  });
  return { repo, policy, base, added, block, read, commit, asked: () => asked };
}

const refused = async (t: TestContext, setup: Setup, reason: RegExp) => {
  const result = await (await world(t, setup)).read();
  assert.equal(result.anchor, undefined, JSON.stringify(setup));
  assert.match(result.reason!, reason, JSON.stringify(setup));
};

test("the policy schema takes the whole anchor block and nothing else", () => {
  const block = { repository, default_branch: "main", commit: "a".repeat(40), sequence: 0,
    health_floor: "sha256:" + "b".repeat(64), approval_pr: 1 };
  const ok = (value: unknown) => validate("tenet-yaml", { standard: "0.1", level: "observe", health: { indicators: {}, ...value as object } }).ok;
  const plain = validate("tenet-yaml", { standard: "0.1", level: "observe", health: { indicators: {} } });
  assert.equal(ok({ integration_anchor: block }), plain.ok);
  assert.equal(plain.ok, true, JSON.stringify(plain));
  const { approval_pr: _, ...partial } = block;
  for (const wrong of [partial, { ...block, extra: 1 }, { ...block, sequence: 1 }, { ...block, commit: "abc" },
    { ...block, approval_pr: 0 }, { ...block, health_floor: "b".repeat(64) }]) {
    assert.equal(ok({ integration_anchor: wrong }), false, JSON.stringify(wrong));
  }
});

test("a project without the block has no anchor and asks the forge nothing", async (t) => {
  const { read, base, asked } = await world(t);
  assert.deepEqual(await read(base), { reason: "no reviewed anchor" });
  assert.equal(asked(), 0);
});

test("an approved block starts at its commit with sequence zero", async (t) => {
  const { read, base, commit } = await world(t);
  assert.deepEqual(await read(), { anchor: { commit: base, seq: 0 }, known: [] });
  assert.deepEqual(await read(await commit("later work")), { anchor: { commit: base, seq: 0 }, known: [] });
});

test("only an approval the earlier policy allows counts", async (t) => {
  await refused(t, { decided: false }, /not approved/);
  await refused(t, { kind: "reject" }, /not approved/);
  await refused(t, { account: "stranger" }, /not approved/);
  // The pull request cannot make its own approver.
  await refused(t, { account: "intruder", headOwners: [{ id: "x", forge_accounts: ["intruder"] }] }, /not approved/);
  await refused(t, { level: "verify", author: "owner-account" }, /not approved/);
  await refused(t, { level: "assure" }, /not approved/);
  await refused(t, { merged: false }, /not merged/);
});

test("the block must name this repository, branch, floor and first-parent history", async (t) => {
  await refused(t, { block: { repository: "other/project" } }, /another repository/);
  await refused(t, { block: { default_branch: "release" } }, /another repository or branch/);
  await refused(t, { block: { health_floor: "sha256:" + "0".repeat(64) } }, /health floor/);
  await refused(t, { block: { commit: "f".repeat(40) } }, /first-parent history/);
});

test("a changed block is not covered by the earlier approval", async (t) => {
  const { read, repo, policy, added, commit } = await world(t);
  policy.health.integration_anchor = { ...policy.health.integration_anchor, commit: added };
  await repo.write("tenet.yaml", JSON.stringify(policy));
  const result = await read(await commit("move the anchor"));
  assert.equal(result.anchor, undefined);
  assert.match(result.reason!, /not approved/);
});

async function asking(t: TestContext, block: Record<string, unknown> = {}) {
  const made = await world(t, { block });
  const files: Record<string, string> = {};
  const ask = (evaluation: string, head = made.added) => anchorRequest({
    cwd: made.repo.path, pr: { number: 9, head, author: "someone" }, repository, base: made.base, evaluation,
    policy: { level: "protect", owners, health: {} } as never, now: new Date("2026-12-23T00:00:00Z"),
    load: async (ref) => JSON.parse(made.repo.git(["show", `${ref}:tenet.yaml`])),
    records: { read: async () => ({ tip: "1", files: {} }), readDecisions: async () => ({ tip: "1", files }) },
    publish: async () => ({ visible_source_id: "1", presented_at: "2026-12-23T00:00:00Z" }),
  });
  const shown = (request: { evaluation_id: string }) => {
    files[`decisions/presentations/${Object.keys(files).length}.json`] = JSON.stringify(request);
  };
  return { ...made, ask, shown };
}

test("one request for one block and head, whatever the evaluation; a new head asks again", async (t) => {
  const { ask, shown, commit } = await asking(t);
  const first = (await ask("evaluation-one")).handoff!.request!;
  shown(first);
  assert.deepEqual(await ask("evaluation-two"), {});
  const next = (await ask("evaluation-two", await commit("another commit"))).handoff!.request!;
  assert.notEqual(next.evaluation_id, first.evaluation_id);
});

test("an approval of an earlier head does not count", async (t) => {
  const { added, commit, repo, base } = await world(t);
  const later = await commit("pushed after the approval");
  const result = await readIntegrationAnchor({
    cwd: repo.path, head: later, repository, default_branch: "main",
    policy: async (ref) => JSON.parse(repo.git(["show", `${ref}:tenet.yaml`])),
    records: { read: async () => ({ tip: "1", files: {} }), readDecisions: async () => ({ tip: "1", files: {
      ["observations/pr-9/" + "1".repeat(64) + ".json"]: JSON.stringify({ kind: "decision-observation",
        data: { repository, pr: 9, observation: { forge_actor: "owner-account" }, decision: { kind: "approve",
          name: "change-policy", target: "tenet.yaml", actor: "ved",
          subject: { kind: "commit", digest: decisionRevision(added), base: decisionRevision(base) },
          proof: { strength: "forge-verified", via: "review", policy_revision: decisionRevision(base) } } } }) } }) },
    forge: { getPullRequest: async () => ({ number: 9, body: "", head: later, base, author: "someone",
      mergedAt: "2026-12-23T00:00:00Z", mergeCommit: later }) },
  });
  assert.equal(result.anchor, undefined);
});

test("a branch that is no branch name, or too long, is refused with a reason", async (t) => {
  for (const branch of ["main [click](https://evil.example)", "x".repeat(70_000), "-x", "a..b"]) {
    const { ask } = await asking(t, { default_branch: branch });
    const result = await ask("evaluation-one");
    assert.equal(result.handoff, undefined, branch.slice(0, 40));
    assert.match(result.note!, /not a usable branch name/);
  }
});

test("values from the policy are shown as literal text", async (t) => {
  const { ask } = await asking(t, { default_branch: "release/(x)`z" });
  const { question } = (await ask("evaluation-one")).handoff!.request!;
  assert.match(question, /branch `release\/\(x\) z`/);
  assert.ok(question.length < 4_000);
});

test("an indexed receipt the evidence store lost is listed at adoption, as replay reports it", async (t) => {
  const { repo, base } = await world(t);
  const name = `health/integrations/${base}.json`;
  const listed = await openAtAdoption({ read: async () => ({ tip: "1", files: { [name]: JSON.stringify({
    schema_version: 1, integration_commit: base, first_observed_at: "2026-12-01T00:00:00Z",
    evidence_store_path: "x", receipt_digest: "sha256:" + "a".repeat(64), conflicts: [] }) } }) },
  repo.path, base, new Date("2026-12-23T00:00:00Z"), {
    evidence: { read: async () => ({ tip: "1", files: {} }) }, verifyKey: undefined,
    repository, default_branch: "main" });
  assert.deepEqual(listed, [`the indexed receipt is missing for ${base}`]);
});

test("a waiver whose review was dismissed is not listed at adoption; a standing one is", async (t) => {
  const { repo, base } = await world(t);
  const waiver = (target: string) => JSON.stringify({ kind: "waive", name: "accept-health-regression", target,
    expiry: "2027-01-01T00:00:00Z" });
  const seen = (source: string, state: string) => JSON.stringify({ kind: "decision-observation", data: { repository, pr: 1,
    source_kind: "pull_request_review", observation: { forge_source_id: source, state, created_at: "2026-12-01T00:00:00Z",
      content_digest: "sha256:" + sha256(state) } } });
  const [gone, standing, later] = ["a", "b", "c"].map((digit) => digit.repeat(64));
  const files = { [`decisions/${gone}.json`]: waiver("withdrawn"), [`decisions/${standing}.json`]: waiver("standing"),
    [`observations/pr-1/${gone}.json`]: seen("41", "approved"), [`observations/pr-1/${standing}.json`]: seen("42", "approved"),
    [`observations/pr-1/${later}.json`]: seen("41", "dismissed") };
  // The real reader: a stand-in that returned any path once hid that `read` never returns observations.
  const origin = await tmpRepo("cp0063-records-origin");
  t.after(origin.cleanup);
  repo.git(["remote", "add", "origin", origin.path]);
  const records = new GitRecords(repo.path);
  assert.equal(await records.write({ tip: null, files: {} }, files, "records"), true);
  const listed = await openAtAdoption(records,
  repo.path, base, new Date("2026-12-23T00:00:00Z"), {
    evidence: { read: async () => ({ tip: "1", files: {} }) }, verifyKey: undefined,
    repository, default_branch: "main" });
  assert.deepEqual(listed, ["standing waived until 2027-01-01T00:00:00Z"]);
});
