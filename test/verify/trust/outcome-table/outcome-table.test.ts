import assert from "node:assert/strict";
import { test } from "node:test";
import { built } from "../build.ts";

const { requiredOutcome } = await import(built("verify/safe-failure.js"));

test("store loss is neutral below verify and fails at verify", () => {
  const lower = requiredOutcome({ level: "protect", situation: "records-not-kept" });
  const verify = requiredOutcome({ level: "verify", situation: "records-not-kept" });
  assert.equal(lower.conclusion, "neutral");
  assert.equal(verify.conclusion, "failure");
  assert.ok(lower.degraded.includes("results not kept"));
  assert.ok(verify.degraded.includes("results not kept"));
});

test("unavailable required controls never become neutral at verify", () => {
  for (const situation of ["report-missing", "ci-unavailable", "records-not-kept"]) {
    assert.equal(requiredOutcome({ level: "verify", situation }).conclusion, "failure");
  }
});

test("missing trust observations fail a verify-level all-clear result", () => {
  const result = requiredOutcome({ level: "verify", situation: "all-clear" });
  assert.equal(result.conclusion, "failure");
  assert.equal(result.guarantee, "unavailable");
  assert.ok(result.degraded.includes("required trust control unavailable"));
});

test("an evidence value expires at its deadline", () => {
  const result = requiredOutcome({
    level: "verify",
    evaluated_at: "2026-11-23T12:10:00Z",
    evidence_valid_until: "2026-11-23T12:10:00Z",
  });
  assert.equal(result.claim_state, "unsatisfied");
  assert.equal(result.conclusion, "failure");
});

test("a complete verify evaluation preserves enforced-star", () => {
  const result = requiredOutcome({
    level: "verify",
    trust: {
      t1: true,
      t2: true,
      t3: true,
      t4: "enforced",
      merge_requires_status: true,
      stale: false,
    },
    situation: "all-clear",
  });
  assert.equal(result.conclusion, "success");
  assert.equal(result.guarantee, "enforced*");
});

test("shared-account trust degrades the required outcome", () => {
  const result = requiredOutcome({
    level: "verify",
    pr_opened_by_agent_session_for: "ved",
    decision_actor_account: "ved",
    host_t4_attested: false,
  });
  assert.equal(result.t4_attested, false);
  assert.equal(result.guarantee, "detected");
  assert.ok(result.reasons.includes("shared-decision-account"));
});
