import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { buildVerify } from "../../build.ts";

buildVerify();
const { jcs } = await import("../../../../dist/core/hash.js");
const { personPresentPayload, verifyPersonPresent } = await import("../../../../dist/verify/attest.js");

const request = {
  repository: "fixture/project",
  work: "CP-0046",
  request_id: "request-1",
  evaluation_id: "evaluation-1",
  subject: "a".repeat(40),
  policy_revision: "policy-1",
  decision_kind: "release",
  expires_at: "2030-01-01T00:00:00Z",
};

test("person-present payload is the exact canonical wire record", () => {
  const payload = personPresentPayload(request, { id: "approve" }, { id: "owner" }, "challenge-1");
  const expected = {
    domain: "tenet.decision.person-present.v1",
    repository: request.repository,
    work: request.work,
    request_id: request.request_id,
    evaluation_id: request.evaluation_id,
    subject: request.subject,
    policy_revision: request.policy_revision,
    decision_kind: request.decision_kind,
    choice_id: "approve",
    actor_id: "owner",
    challenge: "challenge-1",
    expires_at: request.expires_at,
  };
  assert.equal(payload.toString("utf8"), jcs(expected));
});

test("person-present subjects must be non-empty strings or objects", () => {
  assert.throws(() => personPresentPayload(
    { ...request, subject: "" }, "approve", "owner", "empty-subject",
  ), /missing subject/);
  assert.throws(() => personPresentPayload(
    { ...request, subject: {} }, "approve", "owner", "empty-subject",
  ), /missing subject/);
});

test("ordinary keys are valid signatures but presence remains unavailable", () => {
  const pair = generateKeyPairSync("ed25519");
  const payload = personPresentPayload(request, "approve", "owner", "ordinary-1");
  const signature = sign(null, payload, pair.privateKey);
  assert.deepEqual(verifyPersonPresent({
    payload,
    signature,
    key: pair.publicKey,
    now: "2029-01-01T00:00:00Z",
  }), {
    valid: true,
    accepted: false,
    user_presence: "unavailable",
    challenge_consumed: false,
    error_kind: "missing-user-presence",
  });
});

test("presence consumes a challenge atomically and redelivery is exact", () => {
  const pair = generateKeyPairSync("ed25519");
  const payload = personPresentPayload(request, "approve", "owner", "observed-1");
  const signature = sign(null, payload, pair.privateKey);
  const key = {
    algorithm: "ed25519" as const,
    key_id: "owner-security-key",
    public_key: pair.publicKey,
    user_presence: "observed" as const,
    actor_id: "owner",
  };
  const challengeStore = new Map();
  const common = {
    payload, signature, key, now: "2029-01-01T00:00:00Z",
    challenge_store: challengeStore,
  };
  const accepted = verifyPersonPresent(common);
  assert.deepEqual(accepted, {
    valid: true,
    accepted: true,
    user_presence: "observed",
    challenge_consumed: true,
  });
  assert.deepEqual(verifyPersonPresent(common), accepted);

  const distinct = personPresentPayload(request, "decline", "owner", "observed-1");
  assert.deepEqual(verifyPersonPresent({
    ...common,
    payload: distinct,
    signature: sign(null, distinct, pair.privateKey),
  }), {
    valid: false,
    accepted: false,
    user_presence: "observed",
    challenge_consumed: false,
    error_kind: "challenge-reused",
  });
});

test("signed bytes cannot transfer to another request or an invalid revocation", () => {
  const pair = generateKeyPairSync("ed25519");
  const payload = personPresentPayload(request, "approve", "owner", "bound-1");
  const signature = sign(null, payload, pair.privateKey);
  const common = {
    payload,
    signature,
    user_presence: "observed" as const,
    now: "2029-01-01T00:00:00Z",
    request,
    choice: "approve",
    actor: "owner",
    challenge: "bound-1",
  };
  assert.equal(verifyPersonPresent({
    ...common,
    key: { keyId: "owner-key", public_key: pair.publicKey },
  }).accepted, true);
  assert.equal(verifyPersonPresent({
    ...common,
    key: { key_id: "owner-key", public_key: pair.publicKey },
    choice: "decline",
  }).accepted, false);
  assert.equal(verifyPersonPresent({
    ...common,
    key: {
      key_id: "owner-key",
      public_key: pair.publicKey,
      revoked_at: "not-a-date",
    },
  }).valid, false);
  const extended = personPresentPayload(
    { ...request, expires_at: "2031-01-01T00:00:00Z" },
    "approve",
    "owner",
    "bound-expiry",
  );
  assert.equal(verifyPersonPresent({
    payload: extended,
    signature: sign(null, extended, pair.privateKey),
    key: { key_id: "owner-key", public_key: pair.publicKey },
    user_presence: "observed",
    request,
    choice: "approve",
    actor: "owner",
    challenge: "bound-expiry",
    now: "2029-01-01T00:00:00Z",
  }).valid, false);
  assert.equal(verifyPersonPresent({
    ...common,
    key: {
      key_id: "bob-key",
      actor_id: "bob",
      public_key: pair.publicKey,
    },
    actor_id: "owner",
  }).valid, false);
  assert.equal(verifyPersonPresent({
    ...common,
    key: {
      key_id: "owner-key",
      actor_id: "owner",
      public_key: pair.publicKey,
      revoked: Date.UTC(2031, 0, 1),
    },
  }).valid, true);
});

test("missing touch and expired signatures are not accepted", () => {
  const pair = generateKeyPairSync("ed25519");
  const payload = personPresentPayload(request, "approve", "owner", "none-1");
  const signature = sign(null, payload, pair.privateKey);
  assert.equal(verifyPersonPresent({
    payload, signature, user_presence: "none",
    key: { public_key: pair.publicKey, key_id: "sk-fixture" },
    now: "2029-01-01T00:00:00Z",
  }).error_kind, "missing-user-presence");
  assert.deepEqual(verifyPersonPresent({
    payload, signature, user_presence: "observed",
    key: { public_key: pair.publicKey, key_id: "sk-fixture" },
    now: "2030-01-01T00:00:00Z",
  }), {
    valid: false, accepted: false, user_presence: "observed", challenge_consumed: false,
  });
});
