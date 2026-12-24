import assert from "node:assert/strict";
import { test } from "node:test";
import { healthAdmission, type ReadinessIssue } from "../../../src/verify/health-readiness.ts";

const gap: ReadinessIssue = { id: "missing-commit", kind: "gap", areas: null, first_observed_at: "2026-12-23T10:00:00Z" };
const states = { payments: { state: "declined" as const, issues: ["missing-commit"] }, docs: { state: "ready" as const, issues: [] } };
const at = new Date("2026-12-24T12:00:00Z");
const opened = "2026-12-24T11:00:00Z";
const input = { readiness: states, issues: [gap], areas: ["payments"], opened, at, lane: "quick" as const, enforced: true };

test("CP0063: the recorder hold applies only to a new express/quick PR in a declined area", () => {
  for (const lane of ["express", "quick"] as const) assert.deepEqual(healthAdmission({ ...input, lane }), { areas: ["payments"], issues: ["missing-commit"] });
  for (const lane of ["careful", "deep"] as const) assert.equal(healthAdmission({ ...input, lane }), undefined);
  assert.equal(healthAdmission({ ...input, areas: ["docs"] }), undefined);
  assert.equal(healthAdmission({ ...input, areas: [] }), undefined);
  assert.equal(healthAdmission({ ...input, enforced: false }), undefined);
  assert.equal(healthAdmission({ ...input, opened: "2026-12-23T11:00:00Z" }), undefined);
  assert.equal(healthAdmission({ ...input, opened: "2026-12-24T10:00:00Z" }), undefined);
  assert.equal(healthAdmission({ ...input, opened: undefined }), undefined);
  assert.equal(healthAdmission({ ...input, at: new Date("2026-12-24T09:59:59Z") }), undefined);
  assert.equal(healthAdmission({ ...input, issues: [{ ...gap, first_observed_at: null }] }), undefined);
});

test("CP0063: a durable provenance failure cannot bypass the hold", () => {
  const issue = { id: "missing-commit", kind: "provenance" as const, areas: null };
  const integrations = [{ commit: "missing-commit", state: "declined" as const, first_observed_at: "2026-12-23T10:00:00Z" }];
  assert.deepEqual(healthAdmission({ ...input, issues: [issue], integrations }), { areas: ["payments"], issues: ["missing-commit"] });
  assert.equal(healthAdmission({ ...input, issues: [issue], integrations: [{ commit: "missing-commit", state: "declined", first_observed_at: null }] }), undefined);
});
