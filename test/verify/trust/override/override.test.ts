import assert from "node:assert/strict";
import { test } from "node:test";
import { built } from "../build.ts";

const { requiredOutcome } = await import(built("verify/safe-failure.js"));

test("explicit overrides remain labelled as accepted without verification", () => {
  const result = requiredOutcome({
    level: "verify",
    waiver: {
      kind: "waive",
      name: "override",
      actor: "ved",
      reason: "Emergency hotfix",
      expiry: "2026-11-24T00:00:00Z",
    },
    as_of: "2026-11-23T12:00:00Z",
  });
  assert.equal(result.accepted_without_verification, true);
  assert.equal(result.label, "accepted-without-verification");
  assert.ok(result.reasons.includes("accepted-without-verification"));
  assert.equal(result.guarantee, "advisory");
});
