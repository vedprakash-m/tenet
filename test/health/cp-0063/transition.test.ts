import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateMergeTransition,
  type MergeBasis,
} from "../../../src/verify/health-transition.ts";

const at = new Date("2026-12-23T12:00:00Z");
const member = "pr-63";

function basis(overrides: Partial<MergeBasis> = {}): MergeBasis {
  return {
    target_commit: "base",
    policy_digest: "policy",
    floor_digest: "floor",
    records_tip: "records",
    health_basis_digest: "effective-floor",
    candidate: { id: "candidate", tested_commit: "tested", member_work: [member] },
    waiver_expiries: { waiver: "2026-12-23T12:01:00Z" },
    required_controls: { health: "passed-evidence" },
    ...overrides,
  };
}

test("the fallback detects an unchanged basis and provides no merge authority", () => {
  const current = basis();
  assert.deepEqual(evaluateMergeTransition({ basis: current, passed: true }, current, at), {
    verdict: "detected", basis: current, findings: [],
  });
  assert.equal(evaluateMergeTransition({ basis: current, passed: false }, current, at).verdict, "refused");
});

test("a records-only floor change requires a new evaluation in either arrival order", () => {
  const original = basis();
  const changed = basis({ records_tip: "new-records", health_basis_digest: "tighter-floor" });
  for (const [previous, current] of [[original, changed], [changed, original]] as const) {
    assert.deepEqual(evaluateMergeTransition({ basis: previous, passed: true }, current, at), {
      verdict: "re-evaluate", basis: current, findings: ["basis_changed"],
    });
  }
});

test("expiry at the refresh instant discards success even when the waiver is gone", () => {
  const previous = basis({ waiver_expiries: { waiver: at.toISOString() } });
  for (const current of [previous, basis({ waiver_expiries: {} })]) {
    assert.deepEqual(evaluateMergeTransition({ basis: previous, passed: true }, current, at).findings, [
      "waiver_expired",
    ]);
  }
  const beforeExpiry = new Date(at.getTime() - 1);
  assert.equal(evaluateMergeTransition({ basis: previous, passed: true }, previous, beforeExpiry).verdict, "detected");
});

test("candidate replacement and unavailable controls cannot inherit a passing evaluation", () => {
  const original = basis();
  const replacement = basis({ candidate: { ...original.candidate, tested_commit: "replacement" } });
  assert.deepEqual(evaluateMergeTransition({ basis: original, passed: true }, replacement, at).findings, [
    "candidate_superseded",
  ]);
  for (const current of [null, basis({ required_controls: {} }), basis({ required_controls: { health: null } })]) {
    assert.equal(evaluateMergeTransition({ basis: original, passed: true }, current, at).verdict, "unavailable");
  }
  assert.deepEqual(evaluateMergeTransition({ basis: original, passed: true },
    basis({ waiver_expiries: { waiver: "invalid" } }), at).findings, ["required_control_unavailable"]);
});

test("a changed policy, committed floor, waiver, or control evidence changes the basis", () => {
  const previous = basis();
  for (const current of [
    basis({ target_commit: "other-base" }),
    basis({ policy_digest: "other-policy" }),
    basis({ floor_digest: "other-floor" }),
    basis({ waiver_expiries: { other: "2026-12-23T12:01:00Z" } }),
    basis({ required_controls: { health: "other-evidence" } }),
  ]) {
    assert.deepEqual(evaluateMergeTransition({ basis: previous, passed: true }, current, at).findings, ["basis_changed"]);
  }
});

test("an unrelated records append changes the observed tip but not the verdict", () => {
  const original = basis();
  const current = basis({ records_tip: "recorder-proof-was-appended" });
  assert.deepEqual(evaluateMergeTransition({ basis: original, passed: true }, current, at), {
    verdict: "detected", basis: current, findings: [],
  });
  assert.equal(evaluateMergeTransition({ basis: original, passed: true },
    basis({ records_tip: undefined }), at).verdict, "unavailable");
});
