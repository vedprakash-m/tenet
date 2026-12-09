import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { provenanceFixture } from "../record-fixtures.ts";

test("a bundle from the wrong run is refused before report evaluation", async (t) => {
  const { results } = await provenanceFixture(t, "wrong-run");
  assert.equal(results.length, 1);
  assert.ok(results[0].card.degraded.includes("not checked: bundle refused (TN-RECORD-BUNDLE)"));
  assert.equal(results[0].card.tests.total, 0);
});

test("an unavailable signing control fails closed at verify", async (t) => {
  const { results } = await provenanceFixture(t, "wrong-run", { level: "verify" });
  assert.equal(results[0].conclusion, "failure");
  assert.ok(results[0].card.degraded.includes("unsigned"));
  assert.equal(results[0].card.tests.total, 0);
});

test("a verify policy with an invalid lock fails closed even without base parent", async (t) => {
  const { results } = await provenanceFixture(t, "fork", {
    level: "verify",
    lockFailure: true,
  });
  assert.ok(results.every((result) => result.conclusion === "failure"));
});

test("verify publishes no transient success before required stores are complete", async (t) => {
  const pair = generateKeyPairSync("ed25519");
  const evidence = {
    files: {},
    read: async () => ({ tip: null, files: {} }),
    write: async () => false,
  };
  const { results, published } = await provenanceFixture(t, "fork", {
    level: "verify",
    signingKey: { key_id: "store-key", private_key: pair.privateKey },
    evidence,
  });
  assert.ok(results.every((result) => result.conclusion === "failure"));
  assert.ok(results.every((result) => result.wrote === false));
  assert.equal(published.length, 1);
  assert.equal(published[0].conclusion, "failure");
  assert.ok(results.every((result) => result.card.degraded.includes("results not kept")));
});

test("a non-PR recorder run resolves verify policy before a partial bundle failure", async (t) => {
  const { results } = await provenanceFixture(t, "merge-group", {
    level: "verify",
    omitEventBase: true,
    missingBundles: true,
  });
  assert.equal(results[0].conclusion, "failure");
  assert.ok(
    results[0].card.degraded.includes("not checked: 2 of 2 bundles unavailable"),
    JSON.stringify(results[0].card.degraded),
  );
});

test("pull-request target base wins over the checked-out policy fallback", async (t) => {
  const { policyRefs, base, head } = await provenanceFixture(t, "fork", {
    checkedOutPolicyBase: true,
  });
  assert.notEqual(base, head);
  assert.ok(policyRefs.length > 0);
  assert.equal(policyRefs[0], base);
  assert.notEqual(policyRefs[0], head);
});
