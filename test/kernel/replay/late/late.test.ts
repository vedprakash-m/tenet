import assert from "node:assert/strict";
import { test } from "node:test";
import { built } from "../build.ts";

const { replay } = await import(built("kernel/replay.js"));

test("late evidence only supports the later recorded evaluation", () => {
  const history = [
    {
      id: "01JDF000000000000000000021",
      prev: [],
      type: "work.created",
      work: "pr-11",
      time: "2026-11-23T12:00:00Z",
      data: { station: "build" },
    },
    {
      id: "01JDF000000000000000000022",
      prev: ["01JDF000000000000000000021"],
      type: "gate",
      work: "pr-11",
      time: "2026-11-23T12:04:00Z",
      data: {
        verdict: "advance",
        evaluated_at: "2026-11-23T12:04:00Z",
        argument: [{ claim: "AB-1", evidence: "EV-LATE" }],
      },
    },
    {
      id: "01JDF000000000000000000023",
      prev: ["01JDF000000000000000000022"],
      type: "work.moved",
      work: "pr-11",
      time: "2026-11-23T12:05:00Z",
      data: { station: "verify" },
    },
    {
      id: "01JDF000000000000000000024",
      prev: ["01JDF000000000000000000023"],
      type: "gate",
      work: "pr-11",
      time: "2026-11-23T12:12:00Z",
      data: {
        verdict: "advance",
        evaluated_at: "2026-11-23T12:12:00Z",
        argument: [{ claim: "AB-1", evidence: "EV-LATE" }],
      },
    },
    {
      id: "01JDF000000000000000000025",
      prev: ["01JDF000000000000000000024"],
      type: "work.moved",
      work: "pr-11",
      time: "2026-11-23T12:13:00Z",
      data: { station: "attest" },
    },
  ];
  const snapshot = {
    evidence_store: [{
      id: "EV-LATE",
      result: "pass",
      recorded_at: "2026-11-23T12:10:00Z",
      valid_until: "2026-11-23T13:00:00Z",
    }],
  };
  const earlier = replay(history, snapshot, "2026-11-23T12:06:00Z");
  assert.equal(earlier.transitions[0]?.status, "unjustified");
  const later = replay(history, snapshot, "2026-11-23T12:15:00Z");
  assert.equal(later.transitions[1]?.status, "justified");
});
