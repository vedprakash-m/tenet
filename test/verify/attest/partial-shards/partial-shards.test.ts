import assert from "node:assert/strict";
import { test } from "node:test";
import { provenanceFixture } from "../record-fixtures.ts";

test("partial shard delivery is never applied as complete evidence", async (t) => {
  const { results } = await provenanceFixture(t, "partial-shards");
  assert.equal(results.length, 1);
  assert.ok(results[0].card.degraded.includes("not checked: 1 of 2 bundles unavailable"));
  assert.equal(results[0].card.items[0].result, "not-run");
  assert.equal(results[0].card.tests.total, 0);
});
