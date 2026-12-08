import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { buildVerify } from "../../build.ts";

buildVerify();
const { signReceipt, verifyReceipt } = await import("../../../../dist/core/sign.js");

test("tampered receipt bytes and signatures never count as signed evidence", () => {
  const pair = generateKeyPairSync("ed25519");
  const key = { key_id: "tamper-key", private_key: pair.privateKey, public_key: pair.publicKey };
  const signed = signReceipt({
    id: "tampered",
    subject_digest: "sha256:" + "d".repeat(64),
    result: "pass",
  }, key);
  const changed = verifyReceipt({ ...signed, receipt: { ...signed.receipt, result: "fail" }, key });
  assert.deepEqual(changed, {
    valid: false,
    evidence_state: "unsigned",
    backend: "ed25519",
    store_path: signed.envelope.store_path,
  });
  assert.equal(verifyReceipt({
    receipt: signed.receipt,
    envelope: { ...signed.envelope, signature: "not a signature" },
    key,
  }).valid, false);
  assert.equal(verifyReceipt({
    receipt: signed.receipt,
    envelope: { ...signed.envelope, key_id: "changed-key" },
    key: pair.publicKey,
  }).valid, false);
  assert.equal(verifyReceipt({ ...signed, key: undefined }).valid, false);
  assert.equal(verifyReceipt({
    ...signed,
    envelope: { ...signed.envelope, algorithm: "unknown" as never },
    key,
  }).valid, false);
});
