import assert from "node:assert/strict";
import { test } from "node:test";
import { built } from "../build.ts";

const { replay } = await import(built("kernel/replay.js"));

const history = [
  {
    id: "01JDF000000000000000000001",
    prev: [],
    type: "work.created",
    work: "pr-6",
    time: "2026-11-23T11:50:00Z",
    data: { station: "build" },
  },
  {
    id: "01JDF000000000000000000002",
    prev: ["01JDF000000000000000000001"],
    type: "work.moved",
    work: "pr-6",
    time: "2026-11-23T12:00:00Z",
    data: { station: "verify", tentative: true },
  },
];

test("tentative moves become unjustified at the exact expiry boundary", () => {
  const before = replay(history, { pending_hours: 24 }, "2026-11-24T11:59:59Z");
  assert.deepEqual(before.transitions, [{
    event_id: "01JDF000000000000000000002",
    type: "work.moved",
    status: "pending-evidence",
  }]);
  const at = replay(history, { pending_hours: 24 }, "2026-11-24T12:00:00Z");
  assert.deepEqual(at.transitions, [{
    event_id: "01JDF000000000000000000002",
    type: "work.moved",
    status: "unjustified",
  }]);
});

test("an ordinary move without a recorded advancing gate is unjustified", () => {
  const created = history[0];
  const moved = history[1];
  assert.ok(created && moved);
  const result = replay([created, {
    ...moved,
    data: { station: "verify" },
  }], {}, "2026-11-25T00:00:00Z");
  assert.equal(result.transitions[0]?.status, "unjustified");
});

test("mixed history requires an explicit work selection", () => {
  const created = history[0];
  assert.ok(created);
  const other = { ...created, id: "01JDF000000000000000000003", work: "pr-7" };
  assert.throws(() => replay([created, other], {}, "2026-11-23T12:00:00Z"),
    /work is required/);
});
