import assert from "node:assert/strict";
import { test } from "node:test";
import { built } from "../build.ts";

const { replay } = await import(built("kernel/replay.js"));

test("evidence expired at the historical evaluation instant cannot justify a move", () => {
  const result = replay([
    {
      id: "01JDF000000000000000000011",
      prev: [],
      type: "work.created",
      work: "pr-10",
      time: "2026-11-23T12:00:00Z",
      data: { station: "build" },
    },
    {
      id: "01JDF000000000000000000012",
      prev: ["01JDF000000000000000000011"],
      type: "gate",
      work: "pr-10",
      time: "2026-11-23T12:04:00Z",
      data: {
        verdict: "advance",
        evaluated_at: "2026-11-23T12:04:00Z",
        argument: [{ claim: "AB-1", evidence: "EV-EXPIRED" }],
      },
    },
    {
      id: "01JDF000000000000000000013",
      prev: ["01JDF000000000000000000012"],
      type: "work.moved",
      work: "pr-10",
      time: "2026-11-23T12:05:00Z",
      data: { station: "verify" },
    },
  ], {
    evidence_store: [{
      id: "EV-EXPIRED",
      result: "pass",
      valid_until: "2026-11-23T12:04:00Z",
    }],
  }, "2026-11-23T12:10:00Z");
  assert.equal(result.transitions[0]?.status, "unjustified");
});
