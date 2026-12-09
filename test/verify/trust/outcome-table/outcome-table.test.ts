import assert from "node:assert/strict";
import { test } from "node:test";
import { built } from "../build.ts";

const { requiredOutcome } = await import(built("verify/safe-failure.js"));
const { observeTrust } = await import(built("verify/trust.js"));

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

test("a complete verify evaluation without an evaluation instant is detected", () => {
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
  assert.equal(result.guarantee, "detected");
  assert.equal(result.stale, true);
});

test("an as_of evaluation without an observation time is stale and detected", () => {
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
    as_of: "2026-11-23T12:00:00Z",
    situation: "all-clear",
  });
  assert.equal(result.conclusion, "success");
  assert.equal(result.guarantee, "detected");
  assert.equal(result.stale, true);
});

test("an invalid stored observation time is stale instead of throwing without an evaluation instant", () => {
  const result = requiredOutcome({
    level: "verify",
    trust: {
      t1: true,
      t2: true,
      t3: true,
      t4: "enforced",
      merge_requires_status: true,
      observed_at: "not-a-date",
    },
    situation: "all-clear",
  });
  assert.equal(result.guarantee, "detected");
  assert.equal(result.stale, true);
});

test("the evaluation_instant compatibility alias does not replace as_of precedence", () => {
  const result = requiredOutcome({
    level: "verify",
    trust: {
      t1: true,
      t2: true,
      t3: true,
      t4: "enforced",
      merge_requires_status: true,
      observed_at: "2026-11-23T11:59:59Z",
    },
    as_of: "2026-11-23T12:00:00Z",
    evaluation_instant: "2026-01-01T00:00:00Z",
    situation: "all-clear",
  });
  assert.equal(result.guarantee, "enforced*");
  assert.equal(result.stale, false);
});

test("one compatibility evaluation instant drives trust and expiry", () => {
  const result = requiredOutcome({
    level: "verify",
    trust: {
      t1: true,
      t2: true,
      t3: true,
      t4: "enforced",
      merge_requires_status: true,
      observed_at: "2026-11-23T11:59:59Z",
    },
    evaluation_instant: "2026-11-23T12:00:00Z",
    evaluated_at: "2026-11-23T12:10:00Z",
    evidence_valid_until: "2026-11-23T12:05:00Z",
    situation: "all-clear",
  });
  assert.equal(result.guarantee, "enforced*");
  assert.equal(result.stale, false);
  assert.equal(result.claim_state, undefined);
  assert.equal(result.conclusion, "success");
});

test("an as_of evaluation with an observation time preserves enforced-star", () => {
  const result = requiredOutcome({
    level: "verify",
    trust: {
      t1: true,
      t2: true,
      t3: true,
      t4: "enforced",
      merge_requires_status: true,
      observed_at: "2026-11-23T11:00:00Z",
    },
    as_of: "2026-11-23T12:00:00Z",
    situation: "all-clear",
  });
  assert.equal(result.conclusion, "success");
  assert.equal(result.guarantee, "enforced*");
});

test("stored trust guarantees are recomputed at the requested evaluation time", () => {
  const result = requiredOutcome({
    level: "verify",
    trust: {
      t1: true,
      t2: true,
      t3: true,
      t4: "enforced",
      merge_requires_status: true,
      observed_at: "2026-11-16T11:59:59Z",
      stale: false,
      guarantee: "enforced*",
    },
    as_of: "2026-11-23T12:00:00Z",
    situation: "all-clear",
  });
  assert.equal(result.guarantee, "detected");
  assert.equal(result.conclusion, "success");
});

test("a stale computed trust observation cannot be promoted without a new time", () => {
  const result = requiredOutcome({
    level: "verify",
    trust: {
      t1: true,
      t2: true,
      t3: true,
      t4: "enforced",
      merge_requires_status: true,
      observed_at: "2026-11-16T11:59:59Z",
      stale: true,
      guarantee: "detected",
    },
    situation: "all-clear",
  });
  assert.equal(result.guarantee, "detected");
});

test("top-level shared-account facts qualify a supplied trust observation", () => {
  const result = requiredOutcome({
    level: "verify",
    trust: {
      t1: true,
      t2: true,
      t3: true,
      t4: "enforced",
      merge_requires_status: true,
      observed_at: "2026-11-23T11:00:00Z",
    },
    pr_opened_by_agent_session_for: "ved",
    decision_actor_account: "ved",
    host_t4_attested: false,
    as_of: "2026-11-23T12:00:00Z",
  });
  assert.equal(result.guarantee, "detected");
  assert.equal(result.t4_attested, false);
  assert.ok(result.reasons.includes("shared-decision-account"));
});

test("top-level shared-account facts qualify a wrapped observation", () => {
  const result = requiredOutcome({
    level: "verify",
    trust: {
      observation: {
        observed_at: "2026-11-23T11:00:00Z",
        t1: true,
        t2: true,
        t3: true,
        t4: "enforced",
        merge_requires_status: true,
      },
    },
    pr_opened_by_agent_session_for: "ved",
    decision_actor_account: "ved",
    host_t4_attested: false,
    as_of: "2026-11-23T12:00:00Z",
  });
  assert.equal(result.guarantee, "detected");
  assert.equal(result.t4_attested, false);
  assert.ok(result.reasons.includes("shared-decision-account"));
});

test("a normalized shared-account observation retains its downgrade", () => {
  const trust = observeTrust({
    observed_at: "2026-11-23T11:00:00Z",
    t1: true,
    t2: true,
    t3: true,
    t4: "enforced",
    merge_requires_status: true,
    pr_opened_by_agent_session_for: "ved",
    decision_actor_account: "ved",
    host_t4_attested: false,
  }, "2026-11-23T12:00:00Z");
  const result = requiredOutcome({
    level: "verify",
    trust,
    situation: "all-clear",
    as_of: "2026-11-23T12:00:00Z",
  });
  assert.equal(result.guarantee, "detected");
  assert.equal(result.t4_attested, false);
  assert.deepEqual(result.reasons, ["shared-decision-account"]);
});

test("top-level shared-account facts override a wrapped observation", () => {
  const result = requiredOutcome({
    level: "verify",
    trust: {
      observation: {
        observed_at: "2026-11-23T11:00:00Z",
        t1: true,
        t2: true,
        t3: true,
        t4: "enforced",
        merge_requires_status: true,
        pr_opened_by_agent_session_for: "alice",
        decision_actor_account: "bob",
        host_t4_attested: true,
      },
    },
    pr_opened_by_agent_session_for: "ved",
    decision_actor_account: "ved",
    host_t4_attested: false,
    as_of: "2026-11-23T12:00:00Z",
  });
  assert.equal(result.guarantee, "detected");
  assert.equal(result.t4_attested, false);
  assert.deepEqual(result.reasons, ["shared-decision-account"]);
});

test("expiry preserves the original degraded outcome", () => {
  const storeLoss = requiredOutcome({
    level: "verify",
    situation: "records-not-kept",
    evaluated_at: "2026-11-23T12:10:00Z",
    evidence_valid_until: "2026-11-23T12:10:00Z",
  });
  assert.ok(storeLoss.degraded.includes("results not kept"));
  const checkFailure = requiredOutcome({
    level: "protect",
    situation: "check-failed",
    evaluated_at: "2026-11-23T12:10:00Z",
    evidence_valid_until: "2026-11-23T12:10:00Z",
  });
  assert.equal(checkFailure.conclusion, "failure");
  assert.ok(checkFailure.degraded.includes("check failed after its tests passed"));
});

test("an enforced failure remains failure below verify", () => {
  assert.equal(requiredOutcome({ level: "protect", conclusion: "failure" }).conclusion, "failure");
  assert.equal(requiredOutcome({
    level: "observe",
    evaluation: { conclusion: "failure" },
  }).conclusion, "failure");
  assert.equal(requiredOutcome({
    level: "protect",
    situation: "review-unobservable",
    conclusion: "failure",
  }).conclusion, "failure");
  assert.equal(requiredOutcome({
    level: "verify",
    lane: "explore",
    situation: "no-acceptance",
    conclusion: "failure",
    trust: {
      t1: true,
      t2: true,
      t3: true,
      t4: "enforced",
      merge_requires_status: true,
      observed_at: "2026-11-23T11:00:00Z",
    },
    as_of: "2026-11-23T12:00:00Z",
  }).conclusion, "failure");
});

test("an override expires using a nested evaluation instant", () => {
  const result = requiredOutcome({
    level: "verify",
    situation: "store-loss",
    evaluation: { evaluated_at: "2026-11-25T00:00:00Z" },
    waiver: {
      kind: "waive",
      name: "override",
      expiry: "2026-11-24T00:00:00Z",
    },
  });
  assert.equal(result.accepted_without_verification, undefined);
  assert.equal(result.conclusion, "failure");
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
