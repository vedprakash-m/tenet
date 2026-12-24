import assert from "node:assert/strict";
import { test } from "node:test";
import { tightenHealthBaseline } from "../../../dist/verify/health-tighten.js";

// An active overlay key the reviewed floor does not mention stays (removal is for an approved reset, not built), and
// a run without an enforced observation starts nothing.
const fp = "sha256:" + "1".repeat(64);
const identity = { tool: "checker", tool_version: "1.0.0", config_digest: "sha256:" + "a".repeat(64), scope_digest: "sha256:" + "b".repeat(64) };
const entry = (indicator: string, count: number, reset_seq: number) => ({ area: "payments", indicator,
  kind: "finding_set" as const, ...identity, allowed_counts: { [fp]: count }, reset_seq });
const floorOf = (entries: Record<string, ReturnType<typeof entry>>) => ({ sha256: "f".repeat(64),
  baseline: { schema_version: 1 as const, entries } });
const observed = (key: string, count: number, mode = "enforce") => ({ [key]: { status: "holding" as const,
  mode: mode as "enforce", kind: "finding_set" as const, scope: "area" as const, identity,
  limits: { allowed_counts: { [fp]: count } } } });
const admitted = (predecessor: string | null, observations: ReturnType<typeof observed>) => ({ repository: "example/repo",
  main_commit: "a".repeat(40), records_tip: null, predecessor_sha256: predecessor, observations,
  gates: { protected_tip: true, policy_resolved: true, evidence_proved: true, run_complete: true, waived: false } });

test("[R-175] a floor that does not mention an active key keeps it and its reset epoch", () => {
  const both = floorOf({ "payments::a": entry("a", 4, 1), "payments::b": entry("b", 4, 0) });
  const first = tightenHealthBaseline(both, null, admitted(null, observed("payments::a", 2)));
  assert.equal(first.status, "apply");
  if (first.status !== "apply") return;
  const onlyB = floorOf({ "payments::b": entry("b", 4, 0) });
  const late = tightenHealthBaseline(onlyB, first.overlay, admitted(first.overlay.snapshot_sha256, observed("payments::b", 3)));
  assert.equal(late.status, "apply");
  if (late.status !== "apply") return;
  assert.deepEqual(late.overlay.entries["payments::a"], first.overlay.entries["payments::a"]);
  assert.deepEqual(late.resets, []);
});

test("[R-175] advice-only observations create no first snapshot", () => {
  const floor = floorOf({ "payments::a": entry("a", 4, 0) });
  for (const mode of ["advise", "observe"]) {
    const result = tightenHealthBaseline(floor, null, admitted(null, observed("payments::a", 2, mode)));
    assert.deepEqual(result, { status: "unchanged", reason: "ineligible", overlay: null });
  }
  const none = tightenHealthBaseline(floor, null, admitted(null, {}));
  assert.deepEqual(none, { status: "unchanged", reason: "ineligible", overlay: null });
});
