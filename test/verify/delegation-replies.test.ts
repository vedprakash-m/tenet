import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { sha256 } from "../../dist/core/hash.js";
import { makeRequest, parseDecisionReply, type DecisionAnswerEvent } from "../../dist/verify/decisions.js";
import { GitRecords, persistDecisionAnswer, retainDecisionPresentation, retainDecisionRequest } from "../../dist/verify/records.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const repo = "fixture/project";
const policy = {
  level: "verify" as const,
  owners: [{ id: "alice", forge_accounts: ["Alice"] }, { id: "bob", forge_accounts: ["Bob"] }],
  bots: [],
};
const event = (id: string, actor: string, body: string, at: string): DecisionAnswerEvent => ({
  kind: "issue_comment", repository: repo, source_id: id, actor_login: actor, body, created_at: at,
  content_digest: "sha256:" + sha256(body),
});

test("[AB-1] delegation and revocation replies parse only the exact command grammar", () => {
  assert.deepEqual(parseDecisionReply("/tenet delegate approve-definition bob 2026-12-24T12:00:00Z pr-7"),
    { kind: "delegate", decision: "approve-definition", owner: "bob", expiry: "2026-12-24T12:00:00Z", work: "pr-7" });
  assert.deepEqual(parseDecisionReply("/tenet revoke sha256:abc"), { kind: "revoke", id: "sha256:abc" });
  assert.equal(parseDecisionReply("/tenet delegate approve-definition bob tomorrow pr-7"), null);
  assert.equal(parseDecisionReply("/tenet revoke"), null);
});

test("[AB-2] real recorder and GitRecords grant, apply and revoke a delegation without changing ordinary answers", async (t) => {
  const checkout = await tmpRepo("b1-delegation");
  const origin = await tmpRepo("b1-delegation-origin");
  t.after(checkout.cleanup);
  t.after(origin.cleanup);
  const bare = path.join(origin.path, "records.git");
  origin.git(["init", "--bare", bare]);
  await checkout.write("README.md", "fixture\n");
  checkout.git(["add", "."]);
  checkout.git(["commit", "-qm", "fixture"]);
  checkout.git(["remote", "add", "origin", bare]);
  const head = checkout.git(["rev-parse", "HEAD"]).trim();
  const revision = "sha1:" + head;
  const store = new GitRecords(checkout.path);
  const request = makeRequest({
    repository: repo, work: "pr-7", target: "CP-1234", subject: { kind: "change", digest: revision },
    decision_kind: "approve", decision_name: "approve-definition", definition_digest: "sha256:" + sha256("definition"),
    criteria_digest: "sha256:" + sha256("criteria"), question: "Approve?", choices: [{ id: "3", label: "Approve" }],
    evaluation_id: "eval", policy_revision: revision, allowed_actors: ["alice"],
  });
  assert.equal(await retainDecisionRequest(store, request, async () => {}), true);
  assert.equal(await retainDecisionPresentation(store, request, {
    request_id: request.request_id, repository: repo, work: "pr-7", evaluation_id: "eval", commit: head,
    presented_at: "2026-12-24T10:01:00Z", visible_source_id: "100",
    proof: { owners: policy.owners, level: "verify", pr_author: "author", minimum_strength: "forge-verified" },
  }, async () => {}), true);
  const context = { policy, pr: { number: 7, head, base: head, author: "author" }, committers: ["other"] };
  const current = { evaluation_id: "eval", commit: head };
  const grant = await persistDecisionAnswer({ pr: 7, store, current, event: event("1", "Alice",
    "/tenet delegate approve-definition bob 2026-12-24T12:00:00Z pr-7", "2026-12-24T10:00:00Z"), delegation: context });
  assert.equal(grant.kept, true);
  assert.equal(grant.result.decision?.kind, "delegate");
  const id = grant.result.decision?.id;
  assert.ok(id);
  const answer = await persistDecisionAnswer({ pr: 7, store, current, event: event("2", "Bob",
    "/tenet approve @eval", "2026-12-24T10:02:00Z"), delegation: context });
  assert.equal(answer.result.decision?.actor, "bob");
  const revoke = await persistDecisionAnswer({ pr: 7, store, current, event: event("3", "Alice",
    "/tenet revoke " + id, "2026-12-24T10:03:00Z"), delegation: context });
  assert.equal(revoke.kept, true);
  const after = await persistDecisionAnswer({ pr: 7, store, current, event: event("4", "Bob",
    "/tenet approve @eval", "2026-12-24T10:04:00Z"), delegation: context });
  assert.equal(after.result.decision, null);
  assert.ok(after.result.findings.some(({ code }) => code === "TN-DEC-ACTOR"));
});
