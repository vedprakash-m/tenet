import assert from "node:assert/strict";
import { test } from "node:test";
import { provenanceFixture } from "../record-fixtures.ts";

test("fork pull requests sharing a head are each bound to their own work", async (t) => {
  const { results, head, calls } = await provenanceFixture(t, "fork");
  assert.equal(results.length, 2);
  assert.deepEqual(results.map((result) => result.card.evaluation_id), [
    results[0].card.evaluation_id,
    results[1].card.evaluation_id,
  ]);
  assert.notEqual(results[0].card.evaluation_id, results[1].card.evaluation_id);
  assert.ok(results.every((result) => result.card.tested.commit === head));
  assert.ok(calls.every((value) => value === head));
});
