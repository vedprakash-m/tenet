import assert from "node:assert/strict";
import { test } from "node:test";
import { stricterBaseline } from "../../../dist/verify/health-effective.js";

// CP-0062: the comparison that picks the stricter of the reviewed and the automatic limit, scalar and finding set.
const identity = { area: "a", indicator: "i", tool: "t", tool_version: "1", config_digest: "c", scope_digest: "s" };
function judged(floor: object, automatic: object, direction: "up" | "down" = "up") {
  const out = stricterBaseline({ schema_version: 1, entries: { k: { ...identity, ...floor } } } as never,
    { entries: { k: { ...identity, reset_seq: 0, ...automatic } } } as never,
    { health: { indicators: { i: { kind: "scalar", direction } } } } as never);
  return out.baseline.entries.k as unknown as { value?: number; allowed_counts?: Record<string, number> };
}
const scalar = (value: number) => ({ kind: "scalar", value });

test("[R-175] the stricter scalar limit wins in both directions", () => {
  assert.equal(judged(scalar(80), scalar(90), "up").value, 90);
  assert.equal(judged(scalar(90), scalar(80), "up").value, 90);
  assert.equal(judged(scalar(10), scalar(5), "down").value, 5);
  assert.equal(judged(scalar(5), scalar(10), "down").value, 5);
});

test("[R-175] the smaller allowance wins for each finding", () => {
  const set = (allowed_counts: Record<string, number>) => ({ kind: "finding_set", allowed_counts });
  assert.deepEqual(judged(set({ x: 3, y: 1, z: 2 }), set({ x: 1, y: 2 })).allowed_counts, { x: 1, y: 1, z: 0 });
});
