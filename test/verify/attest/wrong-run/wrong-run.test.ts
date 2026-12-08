import assert from "node:assert/strict";
import { test } from "node:test";
import { provenanceFixture } from "../record-fixtures.ts";

test("a bundle from the wrong run is refused before report evaluation", async (t) => {
  const { results } = await provenanceFixture(t, "wrong-run");
  assert.equal(results.length, 1);
  assert.ok(results[0].card.degraded.includes("not checked: bundle refused (TN-RECORD-BUNDLE)"));
  assert.equal(results[0].card.tests.total, 0);
});
