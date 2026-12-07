import assert from "node:assert/strict";
import { test } from "node:test";
import { built } from "../build.ts";

const { replay } = await import(built("kernel/replay.js"));

test("replay uses the recorded policy snapshot instead of today's stricter policy", () => {
  const result = replay([
    {
      id: "01JDF000000000000000000031",
      prev: [],
      type: "work.created",
      work: "pr-12",
      time: "2026-11-23T12:00:00Z",
      data: { station: "build" },
    },
    {
      id: "01JDF000000000000000000032",
      prev: ["01JDF000000000000000000031"],
      type: "gate",
      work: "pr-12",
      time: "2026-11-23T12:04:00Z",
      data: {
        verdict: "advance",
        evaluated_at: "2026-11-23T12:04:00Z",
        argument: [{ claim: "AB-1", evidence: "EV-1" }],
      },
    },
    {
      id: "01JDF000000000000000000033",
      prev: ["01JDF000000000000000000032"],
      type: "work.moved",
      work: "pr-12",
      time: "2026-11-23T12:05:00Z",
      data: { station: "verify" },
    },
  ], {
    today_policy: { level: "verify", rules: { "new-control": "enforce" } },
    policy_at_eval: { level: "protect", rules: { "acceptance-passed": "enforce" } },
    evidence_store: [{
      id: "EV-1",
      result: "pass",
      valid_until: "2026-11-23T13:00:00Z",
    }],
  }, "2026-11-23T12:10:00Z");
  assert.equal(result.transitions[0]?.status, "justified");
  assert.deepEqual(result.findings, []);
});
