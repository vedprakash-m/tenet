import assert from "node:assert/strict";
import { test } from "node:test";
import { built } from "../build.ts";

const { observeTrust } = await import(built("verify/trust.js"));

test("unavailable merge protection stays separate from observed T1-T3", () => {
  const result = observeTrust({
    observation: {
      observed_at: "2026-11-23T10:00:00Z",
      t1_protected_verifier: true,
      t2_signed_identity: true,
      t3_human_decision_proof: true,
      t4_credential_separation: "declared",
      merge_requires_status: "unavailable",
    },
  }, "2026-11-23T12:00:00Z");
  assert.equal(result.t1, true);
  assert.equal(result.t2, true);
  assert.equal(result.t3, true);
  assert.equal(result.t4, "declared");
  assert.equal(result.merge_requires_status, "unavailable");
  assert.equal(result.guarantee, "detected");
});

test("a shared decision account requires host T4 attestation", () => {
  const result = observeTrust({
    level: "verify",
    pr_opened_by_agent_session_for: "ved",
    decision_actor_account: "ved",
    host_t4_attested: false,
  }, "2026-11-23T12:00:00Z");
  assert.equal(result.t4_attested, false);
  assert.equal(result.guarantee, "detected");
  assert.deepEqual(result.reasons, ["shared-decision-account"]);
});

test("host T4 attestation upgrades a shared-account observation to enforced", () => {
  const result = observeTrust({
    observed_at: "2026-11-23T11:00:00Z",
    t1: true,
    t2: true,
    t3: true,
    merge_requires_status: true,
    pr_opened_by_agent_session_for: "ved",
    decision_actor_account: "ved",
    host_t4_attested: true,
  }, "2026-11-23T12:00:00Z");
  assert.equal(result.t4, "enforced");
  assert.equal(result.t4_attested, true);
  assert.equal(result.guarantee, "enforced*");
});
