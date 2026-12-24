import assert from "node:assert/strict";
import test from "node:test";
import { jcs, sha256 } from "../../dist/core/hash.js";
import { campaignDecision } from "../../dist/verify/campaign-record.js";
import { makeRequest, type DecisionAnswerEvent } from "../../dist/verify/decisions.js";
import { GitRecords, persistDecisionAnswer, retainDecisionPresentation, retainDecisionRequest } from "../../dist/verify/records.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const repo = "fixture/project";
const event = (id: string, actor: string, body: string, at: string): DecisionAnswerEvent => ({
  kind: "issue_comment", repository: repo, source_id: id, actor_login: actor, body, created_at: at,
  content_digest: "sha256:" + sha256(body),
});

test("a campaign approval cannot be delegated, answered by a delegate or inherited from one", async (t) => {
  const origin = await tmpRepo("join-campaign-origin");
  const checkout = await tmpRepo("join-campaign-checkout");
  t.after(async () => { await checkout.cleanup(); await origin.cleanup(); });
  origin.git(["commit", "--allow-empty", "-qm", "base"]);
  checkout.git(["commit", "--allow-empty", "-qm", "base"]);
  checkout.git(["remote", "add", "origin", origin.path]);
  const head = checkout.git(["rev-parse", "HEAD"]).trim();
  const revision = "sha1:" + head;
  const owners = ["alice", "bob"].map((id) => ({ id, forge_accounts: [id] }));
  const campaign = { id: "CP-1000", targets: ["svc-a"], excluded: [], scope: ["services/**"],
    digest: "sha256:" + sha256("campaign") };
  const store = new GitRecords(checkout.path);
  const request = makeRequest({
    repository: repo, work: "pr-7", target: campaign.id, subject: { kind: "campaign", digest: campaign.digest },
    decision_kind: "approve", decision_name: "campaign-approval", question: "Approve?",
    choices: [{ id: "1", label: "approve" }], evaluation_id: "eval", policy_revision: revision, allowed_actors: ["alice"],
  });
  assert.equal(await retainDecisionRequest(store, request, async () => {}), true);
  assert.equal(await retainDecisionPresentation(store, request, {
    request_id: request.request_id, repository: repo, work: "pr-7", evaluation_id: "eval", commit: head,
    presented_at: "2026-12-24T10:00:00Z", visible_source_id: "shown",
    proof: { owners, level: "verify", pr_author: "author", minimum_strength: "forge-verified" },
  }, async () => {}), true);
  const delegation = { policy: { owners, bots: [] }, pr: { number: 7, head, base: head, author: "author" }, committers: ["other"] };
  const answer = (id: string, actor: string, body: string, at: string) => persistDecisionAnswer({ pr: 7, store,
    current: { evaluation_id: "eval", commit: head }, event: event(id, actor, body, at), delegation, policyDigest: revision, wait: async () => {} });
  const grant = await answer("1", "alice", "/tenet delegate campaign-approval bob 2026-12-24T12:00:00Z pr-7",
    "2026-12-24T10:01:00Z");
  assert.equal(grant.result.decision, null);
  assert.ok(grant.result.findings.some(({ code }) => code === "TN-DEC-ACTOR"));
  assert.equal((await answer("2", "bob", "/tenet approve @eval", "2026-12-24T10:02:00Z")).result.decision, null);
  assert.equal(await campaignDecision(store, repo, campaign, revision, 7), undefined);

  // A record that claims a delegation all the same.
  const forged = { kind: "approve", name: "campaign-approval", actor: "bob", target: campaign.id,
    subject: { kind: "campaign", digest: campaign.digest },
    proof: { strength: "forge-verified", via: "reply", policy_revision: revision },
    request_id: request.request_id, evaluation_id: "eval", "x-policy-digest": revision, "x-delegation": "sha256:" + sha256("grant"),
    "x-delegation-authorship": true };
  const name = `observations/pr-7/${"f".repeat(64)}.json`;
  const snapshot = await store.read([name]);
  assert.equal(await store.write(snapshot, { [name]: jcs({ kind: "decision-observation", schema_version: 1,
    data: { repository: repo, pr: 7, decision: forged } }) + "\n" }, "forged"), true);
  assert.equal(await campaignDecision(store, repo, campaign, revision, 7), undefined);

  const holder = await answer("3", "alice", "/tenet approve @eval", "2026-12-24T10:03:00Z");
  assert.equal(holder.result.decision?.actor, "alice");
  assert.equal((await campaignDecision(store, repo, campaign, revision, 7))?.actor, "alice");
});
