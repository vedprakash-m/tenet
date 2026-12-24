import assert from "node:assert/strict";
import test from "node:test";
import { personPresentPayload } from "../../../dist/verify/attest.js";
import { makeRequest } from "../../../dist/verify/decisions.js";
import { assureHoldout, visionRatified } from "../../../dist/verify/person-present.js";
import { securityKey, sshsig } from "./sshsig.ts";

const digest = `sha256:${"a".repeat(64)}`;
const key = securityKey();
const policy = { owners: [{ id: "owner", forge_accounts: ["owner-login"], keys: [{ public_key: key.line, added: "2028-01-01" }] }] };

function signed(evaluation: string, received_at: string, subject = digest) {
  const request = makeRequest({ repository: "fixture/project", work: "pr-1", target: "tenet/vision.md",
    subject: { kind: "document", digest: subject }, decision_kind: "approve", decision_name: "amend-vision",
    question: "Ratify?", choices: [{ id: "1", label: "approve" }], evaluation_id: evaluation,
    policy_revision: `sha1:${"b".repeat(40)}`, allowed_actors: ["owner"], expires_at: "2030-01-01T00:00:00Z" });
  const challenge = `challenge-${evaluation}`;
  const payload = personPresentPayload(request as unknown as Record<string, unknown>, "1", "owner", challenge).toString("utf8");
  const signature = sshsig(key, payload);
  return { request, policy, repository: "fixture/project", received_at, pr_author: "other", challenge, committers: [], bots: [],
    decision: { kind: "approve", actor: "owner", request_id: request.request_id, evaluation_id: evaluation,
      target: request.target, name: "amend-vision", subject: { kind: "document", digest: subject }, proof: { strength: "person-present",
        "x-person-present": { payload, signature, challenge, received_at, choice_id: "1" } }, sig: signature } };
}

test("[AB-B3-5] vision ratification needs two verified decisions on different UTC dates", () => {
  const first = signed("one", "2029-01-01T23:59:59Z");
  const same = signed("two", "2029-01-01T23:59:59Z");
  const next = signed("three", "2029-01-02T00:00:00Z");
  assert.equal(visionRatified([first, same], digest), false);
  assert.equal(visionRatified([first, next], digest), true);
  assert.equal(visionRatified([first, signed("four", "2029-01-02T00:00:00Z", `sha256:${"c".repeat(64)}`)], digest), false);
  assert.equal(visionRatified([first, { ...next, decision: { ...next.decision, sig: "bad" } }], digest), false);
});

test("[AB-B3-6] assure without external holdout is refused, below assure is unchanged", () => {
  assert.equal(assureHoldout({ level: "assure" }), false);
  assert.equal(assureHoldout({ level: "assure", holdout: { mode: "in-repo" } }), false);
  assert.equal(assureHoldout({ level: "assure", holdout: { mode: "external" } }), true);
  assert.equal(assureHoldout({ level: "verify" }), true);
});
