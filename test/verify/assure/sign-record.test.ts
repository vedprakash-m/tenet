import assert from "node:assert/strict";
import test from "node:test";
import { jcs, sha256 } from "../../../dist/core/hash.js";
import { personPresentPayload } from "../../../dist/verify/attest.js";
import { answerRecorderKey, makeRequest, recordAnswer } from "../../../dist/verify/decisions.js";
import { issueKeyChallenge, verifyKeyDecision } from "../../../dist/verify/person-present.js";
import { GitRecords, persistDecisionAnswer, retainDecisionPresentation, retainDecisionRequest } from "../../../dist/verify/records.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";
import { securityKey, sshsig } from "./sshsig.ts";

const at = "2029-01-01T00:00:00Z";

test("[AB-B3-3] the real recorder stores a signed reply and its payload for re-verification", async (t) => {
  const origin = await tmpRepo("b3-sign-origin");
  const checkout = await tmpRepo("b3-sign-checkout");
  t.after(async () => { await checkout.cleanup(); await origin.cleanup(); });
  origin.git(["commit", "--allow-empty", "-qm", "base"]);
  checkout.git(["remote", "add", "origin", origin.path]);
  const store = new GitRecords(checkout.path);
  const key = securityKey();
  const request = makeRequest({
    repository: "fixture/project", work: "pr-1", target: "tenet.yaml",
    subject: { kind: "commit", digest: `sha1:${"a".repeat(40)}` }, decision_kind: "approve",
    decision_name: "change-policy", question: "Approve?", choices: [{ id: "1", label: "approve" }],
    evaluation_id: "evaluation-1", policy_revision: `sha1:${"b".repeat(40)}`, allowed_actors: ["owner"],
    expires_at: "2030-01-01T00:00:00Z",
  });
  const proof = { owners: [{ id: "owner", forge_accounts: ["owner-login"], keys: [{ public_key: key.line, added: "2028-01-01" }] }],
    level: "assure" as const, pr_author: "other", minimum_strength: "person-present" as const };
  assert.equal(await retainDecisionRequest(store, request, async () => {}), true);
  assert.equal(await retainDecisionPresentation(store, request, {
    request_id: request.request_id, repository: request.repository, work: request.work, evaluation_id: request.evaluation_id,
    commit: "c".repeat(40), presented_at: "2028-12-01T00:00:00Z", visible_source_id: "shown", proof,
  }, async () => {}), true);
  const { keyChallengePaths } = await import("../../../dist/verify/person-present.js");
  assert.ok((await store.read([keyChallengePaths(request, "owner").issued])).files[keyChallengePaths(request, "owner").issued]);
  const challenge = await issueKeyChallenge(store, request, "owner", async () => {});
  assert.ok(challenge);
  const payload = personPresentPayload(request as unknown as Record<string, unknown>, "1", "owner", challenge);
  const signature = sshsig(key, payload);
  const event = { kind: "issue_comment" as const, repository: "fixture/project", source_id: "1", actor_login: "owner-login",
    created_at: at, body: `/tenet sign @evaluation-1\n${signature}`, content_digest: `sha256:${sha256(jcs({ body: signature }))}` };
  const result = await persistDecisionAnswer({ pr: 1, event, store, current: { evaluation_id: "evaluation-1", commit: "c".repeat(40) },
    committers: [], bots: [], wait: async () => {} });
  assert.equal(result.kept, true);
  assert.equal(result.result.decision?.proof.strength, "person-present");
  const filed = (await store.readFiledDecisions()).files[`decisions/${answerRecorderKey(request, event)}.json`];
  assert.ok(filed);
  const decision = JSON.parse(filed);
  assert.equal(decision.proof["x-person-present"].payload, payload.toString("utf8"));
  assert.equal(decision.proof["x-person-present"].signature, signature);
  const module = await import("../../../dist/verify/person-present.js");
  assert.equal(module.verifyStoredKeyDecision({ decision, request, policy: { owners: proof.owners }, repository: "fixture/project",
    received_at: at, pr_author: "other", challenge }).accepted, true);
  const snapshot = await store.readDecisions(1);
  const entries = Object.entries({ ...snapshot.files, [`decisions/${answerRecorderKey(request, event)}.json`]: filed });
  assert.equal(module.storedDecisionValid(entries, decision, { repository: "fixture/project", level: "assure", received_at: at }), true);
  assert.equal(module.storedDecisionValid(entries, { ...decision, sig: "bad" }, { repository: "fixture/project", level: "assure", received_at: at }), false);
});

test("[AB-B3-4] person-present approval refuses PR committers and policy bot accounts", () => {
  const key = securityKey();
  const request = makeRequest({ repository: "fixture/project", work: "pr-1", target: "tenet.yaml",
    subject: { kind: "commit", digest: `sha1:${"a".repeat(40)}` }, decision_kind: "approve",
    question: "Approve?", choices: [{ id: "1", label: "approve" }], evaluation_id: "evaluation-1", policy_revision: `sha1:${"b".repeat(40)}`,
    allowed_actors: ["owner"], expires_at: "2030-01-01T00:00:00Z" });
  const payload = personPresentPayload(request as unknown as Record<string, unknown>, "1", "owner", "challenge");
  const signature = sshsig(key, payload);
  const base = { request, choice_id: "1", actor_id: "owner", challenge: "challenge", signature,
    policy: { owners: [{ id: "owner", forge_accounts: ["owner-login"], keys: [{ public_key: key.line, added: "2028-01-01" }] }] },
    repository: "fixture/project", received_at: at, pr_author: "other" };
  assert.deepEqual(verifyKeyDecision({ ...base, committers: ["OWNER-LOGIN"] }), { accepted: false, reason: "self" });
  assert.deepEqual(verifyKeyDecision({ ...base, policy: { ...base.policy, bots: [{ forge_accounts: ["owner-login"] }] } }),
    { accepted: false, reason: "self" });
  assert.equal(verifyKeyDecision(base).accepted, true);
});

test("[AB-B3-7] forge decisions at assure also refuse committers and bot accounts", () => {
  const request = makeRequest({ repository: "fixture/project", work: "pr-1", target: "tenet.yaml",
    subject: { kind: "commit", digest: `sha1:${"a".repeat(40)}` }, decision_kind: "approve",
    question: "Approve?", choices: [], evaluation_id: "evaluation-1", policy_revision: `sha1:${"b".repeat(40)}`,
    allowed_actors: ["owner"], expires_at: "2030-01-01T00:00:00Z" });
  const event = { kind: "issue_comment" as const, repository: "fixture/project", source_id: "1", actor_login: "owner-login",
    created_at: at, body: "/tenet approve @evaluation-1", content_digest: `sha256:${"c".repeat(64)}` };
  const presentation = { request_id: request.request_id, repository: request.repository, work: request.work,
    evaluation_id: request.evaluation_id, commit: "c".repeat(40), presented_at: "2028-12-01T00:00:00Z",
    visible_source_id: "shown", proof: { owners: [{ id: "owner", forge_accounts: ["owner-login"] }], level: "assure" as const,
      pr_author: "other", minimum_strength: "forge-verified" as const } };
  const snapshot = { current_evaluation_id: request.evaluation_id, current_tested_commit: "c".repeat(40), presentation, eligible_count: 1 };
  assert.equal(recordAnswer(request, event, snapshot).decision?.kind, "approve");
  for (const facts of [{ committers: ["owner-login"] }, { bots: ["owner-login"] }]) {
    const answer = recordAnswer(request, event, { ...snapshot, presentation: { ...presentation, proof: { ...presentation.proof, ...facts } } });
    assert.equal(answer.decision, null);
    assert.equal(answer.findings[0]?.code, "TN-DEC-SELF-VERIFY");
  }
});
