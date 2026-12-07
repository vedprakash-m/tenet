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

test("an earlier advance cannot justify a move after a refusal", () => {
  const result = replay([
    {
      id: "01JDF000000000000000000051",
      prev: [],
      type: "work.created",
      work: "pr-15",
      time: "2026-11-23T12:00:00Z",
      data: { station: "define" },
    },
    {
      id: "01JDF000000000000000000052",
      prev: ["01JDF000000000000000000051"],
      type: "gate",
      work: "pr-15",
      time: "2026-11-23T12:01:00Z",
      data: { verdict: "advance", evaluated_at: "2026-11-23T12:01:00Z" },
    },
    {
      id: "01JDF000000000000000000053",
      prev: ["01JDF000000000000000000052"],
      type: "work.moved",
      work: "pr-15",
      time: "2026-11-23T12:02:00Z",
      data: { station: "build" },
    },
    {
      id: "01JDF000000000000000000054",
      prev: ["01JDF000000000000000000053"],
      type: "gate",
      work: "pr-15",
      time: "2026-11-23T12:03:00Z",
      data: { verdict: "refuse", evaluated_at: "2026-11-23T12:03:00Z" },
    },
    {
      id: "01JDF000000000000000000055",
      prev: ["01JDF000000000000000000054"],
      type: "work.moved",
      work: "pr-15",
      time: "2026-11-23T12:04:00Z",
      data: { station: "verify" },
    },
  ], {}, "2026-11-23T12:10:00Z");
  assert.deepEqual(result.transitions.map(({ status }) => status), ["justified", "unjustified"]);
});

test("transition order and duplicates are deterministic", () => {
  const created = {
    id: "01JDF000000000000000000061",
    prev: [],
    type: "work.created",
    work: "pr-16",
    time: "2026-11-23T12:00:00Z",
    data: { station: "build" },
  };
  const moved = {
    id: "01JDF000000000000000000062",
    prev: [created.id],
    type: "work.moved",
    work: "pr-16",
    time: "2026-11-23T12:01:00Z",
    data: { station: "verify", tentative: true },
  };
  const forward = replay([created, moved, moved], {}, "2026-11-23T12:02:00Z");
  const reverse = replay([moved, created, moved], {}, "2026-11-23T12:02:00Z");
  assert.deepEqual(forward.transitions, reverse.transitions);
  assert.equal(forward.transitions.length, 1);
});

test("conflicting moves are not justified when neither transition applied", () => {
  const result = replay([
    {
      id: "01JDF000000000000000000101",
      prev: [],
      type: "work.created",
      work: "pr-18",
      time: "2026-11-23T12:00:00Z",
      data: { station: "build" },
    },
    {
      id: "01JDF000000000000000000102",
      prev: ["01JDF000000000000000000101"],
      type: "gate",
      work: "pr-18",
      time: "2026-11-23T12:01:00Z",
      data: { verdict: "advance", evaluated_at: "2026-11-23T12:01:00Z" },
    },
    {
      id: "01JDF000000000000000000103",
      prev: ["01JDF000000000000000000102"],
      type: "work.moved",
      work: "pr-18",
      time: "2026-11-23T12:02:00Z",
      data: { station: "verify" },
    },
    {
      id: "01JDF000000000000000000104",
      prev: ["01JDF000000000000000000102"],
      type: "work.moved",
      work: "pr-18",
      time: "2026-11-23T12:02:00Z",
      data: { station: "close" },
    },
  ], {}, "2026-11-23T12:10:00Z");
  assert.deepEqual(result.transitions.map(({ status }) => status), [
    "unjustified",
    "unjustified",
  ]);
  assert.equal(result.state?.station, "build");
});
