import assert from "node:assert/strict";
import test from "node:test";
import { evaluateAreaReadiness, healthHoldsLane, type ReadinessIssue } from "../../../src/verify/health-readiness.ts";

const beforeDeadline = new Date("2026-12-24T11:59:59Z");
const atDeadline = new Date("2026-12-24T12:00:00Z");
const areas = { api: "ready", data: "ready" } as const;
const integrationGap: ReadinessIssue = {
  id: "missing-integration", kind: "gap", areas: ["api"], first_observed_at: "2026-12-23T12:00:00Z",
};

test("a gap holds new work on discovery and becomes a decline at exactly 24 hours", () => {
  for (const [at, state] of [[beforeDeadline, "unknown"], [atDeadline, "declined"]] as const) {
    const results = evaluateAreaReadiness(areas, [integrationGap], at);
    assert.deepEqual(results.areas, {
      api: { state, issues: ["missing-integration"] }, data: { state: "ready", issues: [] },
    });
    for (const lane of ["express", "quick"] as const) {
      assert.equal(healthHoldsLane(state, lane, "intake", true), true);
      assert.equal(healthHoldsLane(state, lane, "in-flight", true), false);
      assert.equal(healthHoldsLane(state, lane, "next-gate", true), true);
    }
    for (const lane of ["careful", "deep"] as const) {
      assert.equal(healthHoldsLane(state, lane, "intake", true), false);
    }
  }
});

test("a clean integration never erases an active exception and replay order has no effect", () => {
  const regression: ReadinessIssue = { id: "waived-regression", kind: "regression", areas: ["api"] };
  const facts = [integrationGap, regression];
  const expected = evaluateAreaReadiness(areas, facts, beforeDeadline);
  assert.deepEqual(evaluateAreaReadiness(areas, [...facts].reverse(), beforeDeadline), expected);
  assert.deepEqual(expected.areas.api, { state: "declined", issues: ["missing-integration", "waived-regression"] });
  assert.deepEqual(evaluateAreaReadiness(areas, [regression], atDeadline).areas.api, {
    state: "declined", issues: ["waived-regression"],
  });
  assert.deepEqual(evaluateAreaReadiness(areas, [], atDeadline).areas.api, { state: "ready", issues: [] });
});

test("an unresolved scope and absent observation time retain holds without inventing a deadline", () => {
  const unscopedGap: ReadinessIssue = { ...integrationGap, areas: null, first_observed_at: null };
  assert.deepEqual(evaluateAreaReadiness({ ...areas, data: "declined" }, [unscopedGap], atDeadline).areas, {
    api: { state: "unknown", issues: ["missing-integration"] },
    data: { state: "declined", issues: ["missing-integration"] },
  });
  const failure: ReadinessIssue = { id: "bad-receipt", kind: "provenance", areas: ["api"] };
  assert.deepEqual(evaluateAreaReadiness(areas, [failure], beforeDeadline).areas.api, {
    state: "declined", issues: ["bad-receipt"],
  });
});

test("unresolved issues name areas absent from the readiness input", () => {
  const partial: ReadinessIssue = { ...integrationGap, areas: ["old-data", "api"] };
  const removed: ReadinessIssue = { id: "removed", kind: "regression", areas: ["legacy"] };
  const readiness = evaluateAreaReadiness(areas, [removed, partial], beforeDeadline);
  assert.deepEqual(readiness.unmatched, [
    { id: "missing-integration", areas: ["old-data"] },
    { id: "removed", areas: ["legacy"] },
  ]);
  assert.deepEqual(readiness.areas.api, { state: "unknown", issues: ["missing-integration"] });
});

test("advisory health reports decline without holding any lane", () => {
  const readiness = evaluateAreaReadiness(areas, [integrationGap], atDeadline);
  assert.equal(readiness.areas.api.state, "declined");
  for (const lane of ["express", "quick"] as const) {
    assert.equal(healthHoldsLane("declined", lane, "intake", false), false);
    assert.equal(healthHoldsLane("unknown", lane, "next-gate", false), false);
  }
});
