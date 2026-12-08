import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { buildVerify } from "../../build.ts";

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
