import assert from "node:assert/strict";
import { test } from "node:test";
import { built } from "../build.ts";

const { computeCloseEndpoint, replay, replayCandidate } = await import(built("kernel/replay.js"));

test("close endpoints distinguish verified integration from unverified external close", () => {
  assert.equal(computeCloseEndpoint({
    merged: true,
    all_claims_satisfied: true,
    accepted_without_verification: false,
  }), "integrated");
  assert.equal(computeCloseEndpoint({
    external_close: true,
    merged: true,
    all_claims_satisfied: false,
  }), "implemented-unverified");
  assert.equal(computeCloseEndpoint({ closure_kind: "cancelled", closed: true }), "cancelled");
  assert.equal(computeCloseEndpoint({ closure_kind: "superseded", closed: true }), "superseded");
  assert.equal(computeCloseEndpoint({ closed: false, merged: false }), null);
});

test("replay computes the close endpoint instead of trusting an external endpoint", () => {
  const result = replay([
    {
      id: "01JDF000000000000000000041",
      prev: [],
      type: "work.created",
      work: "pr-13",
      time: "2026-11-23T12:00:00Z",
      data: { station: "verify" },
    },
    {
      id: "01JDF000000000000000000042",
      prev: ["01JDF000000000000000000041"],
      type: "work.closed",
      work: "pr-13",
      time: "2026-11-23T12:10:00Z",
      data: { endpoint: "integrated", forge: { merged: true, external: true } },
    },
  ], {}, "2026-11-23T12:15:00Z");
  assert.equal(result.state?.endpoint, "implemented-unverified");
});

test("an orphan close event cannot compute a closed endpoint", () => {
  const result = replay([
    {
      id: "01JDF000000000000000000043",
      prev: [],
      type: "work.created",
      work: "pr-14",
      time: "2026-11-23T12:00:00Z",
      data: { station: "verify" },
    },
    {
      id: "01JDF000000000000000000044",
      prev: ["01JDF000000000000000000999"],
      type: "work.closed",
      work: "pr-14",
      time: "2026-11-23T12:10:00Z",
      data: { closure_kind: "cancelled" },
    },
  ], {}, "2026-11-23T12:15:00Z");
  assert.equal(result.state?.endpoint, null);
  assert.ok(result.findings.some(({ code }) => code === "TN-EV-ORPHAN"));
});

test("a PR head never establishes the exact merge candidate", () => {
  assert.deepEqual(replayCandidate({
    candidate_id: "mg-10",
    candidate_revision: "cccccccccccccccccccccccccccccccccccccccc",
    pr_head_revision: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  }), {
    candidate_id: "mg-10",
    candidate_revision: "cccccccccccccccccccccccccccccccccccccccc",
    pr_head_satisfies_candidate: false,
  });
});
