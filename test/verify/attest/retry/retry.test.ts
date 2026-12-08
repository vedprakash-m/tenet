import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { buildVerify } from "../../build.ts";
import { provenanceFixture } from "../record-fixtures.ts";

buildVerify();
const { signReceipt } = await import("../../../../dist/core/sign.js");
const { keepEvidence } = await import("../../../../dist/verify/evidence.js");

test("signed evidence retries a raced ref update without changing the immutable bytes", async () => {
  const pair = generateKeyPairSync("ed25519");
  const signed = signReceipt({
    id: "retry-1",
    subject_digest: "sha256:" + "e".repeat(64),
  }, {
    key_id: "retry-key",
    private_key: pair.privateKey,
    public_key: pair.publicKey,
  });
  const files: Record<string, string> = {};
  let writes = 0;
  const store = {
    read: async () => ({ tip: String(writes), files: { ...files } }),
    write: async (_snapshot: { tip: string }, changed: Record<string, string>) => {
      writes += 1;
      if (writes < 3) return false;
      Object.assign(files, changed);
      return true;
    },
  };
  assert.equal(await keepEvidence(store, signed, async () => {}), true);
  assert.equal(writes, 3);
  assert.equal(Object.keys(files).length, 1);
});

test("recorder retries keep independent signed observations for each run attempt", async (t) => {
  const pair = generateKeyPairSync("ed25519");
  const files: Record<string, string> = {};
  const evidence = {
    files,
    read: async () => ({ tip: String(Object.keys(files).length), files: { ...files } }),
    write: async (_snapshot: { tip: string }, changed: Record<string, string>) => {
      Object.assign(files, changed);
      return true;
    },
  };
  const { results } = await provenanceFixture(t, "wrong-run", {
    level: "verify",
    attempts: [1, 2],
    signingKey: { key_id: "retry-key", private_key: pair.privateKey },
    evidence,
  });
  assert.equal(results.length, 2);
  assert.equal(Object.keys(files).length, 2);
  assert.ok(results.every((result) => !result.card.degraded.includes("unsigned")));
});
