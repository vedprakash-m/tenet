import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { storedPolicyDecision } from "../../../dist/commands/rules.js";
import { sha256 } from "../../../dist/core/hash.js";
import { decisionRevision } from "../../../dist/verify/decisions.js";
import { readIntegrationAnchor } from "../../../dist/verify/health-anchor.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const repository = "fixture/project";
const floor = JSON.stringify({ schema_version: 1, entries: {} });
const owners = [{ id: "ved", forge_accounts: ["owner-account"] }];
const anchor = "health.integration_anchor";

type Revisions = Record<"older" | "base" | "tip" | "side" | "added" | "merge", string>;
type Answer = { kind?: string; target?: string; revision?: keyof Revisions; base?: keyof Revisions; head?: string };

/** The default branch moves while the pull request that adds the block is open; it is then merged. */
async function moved(t: TestContext, pushedAgain = false) {
  const repo = await tmpRepo("cp0063-anchor-target");
  t.after(repo.cleanup);
  const policy: Record<string, any> = { level: "protect", owners, health: {} };
  const commit = async (message: string) => {
    repo.git(["add", "."]); repo.git(["commit", "--allow-empty", "-qm", message]);
    return repo.git(["rev-parse", "HEAD"]).trim();
  };
  await repo.write("tenet.yaml", JSON.stringify(policy));
  await repo.write(".tenet/health-baseline.json", floor);
  const older = await commit("older");
  const base = await commit("base");
  const main = repo.git(["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  repo.git(["checkout", "-qb", "side"]);
  const side = await commit("never merged");
  repo.git(["checkout", "-q", main]);
  repo.git(["checkout", "-qb", "feature"]);
  const block = { repository, default_branch: "main", commit: base, sequence: 0,
    health_floor: "sha256:" + sha256(Buffer.from(floor)), approval_pr: 9 };
  policy.health.integration_anchor = block;
  await repo.write("tenet.yaml", JSON.stringify(policy));
  const added = await commit("add the anchor");
  const head = pushedAgain ? await commit("pushed again") : added;
  repo.git(["checkout", "-q", main]);
  await repo.write("other.txt", "someone else's change\n");
  const tip = await commit("the default branch moves");
  repo.git(["merge", "-q", "--no-ff", "-m", "merge", "feature"]);
  const merge = repo.git(["rev-parse", "HEAD"]).trim();
  const revisions: Revisions = { older, base, tip, side, added, merge };
  const read = (answers: Answer[]) => readIntegrationAnchor({
    cwd: repo.path, head: merge, repository, default_branch: "main",
    policy: async (ref) => JSON.parse(repo.git(["show", `${ref}:tenet.yaml`])),
    records: { read: async () => ({ tip: "1", files: {} }), readDecisions: async () => ({ tip: "1", files:
      Object.fromEntries(answers.map((answer, index) => {
        const revision = decisionRevision(revisions[answer.revision ?? "base"]);
        const decision = { kind: answer.kind ?? "approve", ...(answer.kind === "choose" ? { choice_id: "1", request_id: "sha256:" + "c".repeat(64), evaluation_id: "e" } : {}),
          name: "change-policy", target: answer.target ?? anchor,
          actor: "ved", subject: { kind: "commit", digest: decisionRevision(answer.head ?? added),
            base: answer.base ? decisionRevision(revisions[answer.base]) : revision },
          proof: { strength: "forge-verified", via: "review", policy_revision: revision } };
        return [`observations/pr-9/${String(index + 1).repeat(64)}.json`, JSON.stringify({ kind: "decision-observation",
          data: { repository, pr: 9, observation: { forge_actor: "owner-account" }, decision } })];
      })) }) },
    forge: { getPullRequest: async () => ({ number: 9, body: "", head, base: tip, author: "someone",
      mergedAt: "2026-12-23T00:00:00Z", mergeCommit: merge }) },
  });
  return { repo, read, base, added, head };
}

test("an approval of another target does not start", async (t) => {
  const { read } = await moved(t);
  const result = await read([{ target: "tenet.yaml" }]);
  assert.equal(result.anchor, undefined);
  assert.match(result.reason!, /not approved/);
});

test("a stop on another target does not block", async (t) => {
  const { read, base } = await moved(t);
  const result = await read([{}, { kind: "choose", target: "tenet.yaml" }]);
  assert.deepEqual(result.anchor, { commit: base, seq: 0 }, result.reason);
});

test("an approval asked before or after the default branch moved still counts", async (t) => {
  const { read, base } = await moved(t);
  for (const revision of ["base", "tip"] as const) {
    assert.deepEqual((await read([{ revision }])).anchor, { commit: base, seq: 0 }, revision);
  }
});

test("an approval under an unrelated policy revision is refused", async (t) => {
  const { read } = await moved(t);
  for (const answer of [{ revision: "older" }, { revision: "side" }, { revision: "added" }, { revision: "merge" },
    { revision: "base", base: "tip" }] as const) {
    assert.equal((await read([answer])).anchor, undefined, JSON.stringify(answer));
  }
});

test("the approval of a starting commit is no approval to raise the level", async (t) => {
  const repo = await tmpRepo("cp0063-anchor-level");
  t.after(repo.cleanup);
  const stored = async (target: string) => {
    await repo.write("decisions/one.json", JSON.stringify({ decision: { id: "one", kind: "approve",
      name: "change-policy", target, proof: { strength: "forge-verified" } } }));
    repo.git(["add", "."]); repo.git(["commit", "-qm", target]);
    repo.git(["update-ref", "refs/tenet/records", "HEAD"]);
    return storedPolicyDecision(repo.path);
  };
  assert.ok(await stored("health-ratchet"), "the control decision was not read");
  assert.equal(await stored(anchor), undefined);
});

test("a stop on the starting commit still blocks", async (t) => {
  const { read } = await moved(t);
  assert.match((await read([{}, { kind: "choose" }])).reason!, /refused or withdrawn/);
});

test("an approval of an earlier head does not count, and one of the merged head does", async (t) => {
  const { read, base, added, head } = await moved(t, true);
  assert.notEqual(head, added);
  assert.equal((await read([{ head: added }])).anchor, undefined);
  assert.deepEqual((await read([{ head }])).anchor, { commit: base, seq: 0 });
});
