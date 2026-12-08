import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { buildVerify } from "../../build.ts";

buildVerify();
const { signReceipt, verifyReceipt } = await import("../../../../dist/core/sign.js");
const { evidenceFiles, keepEvidence } = await import("../../../../dist/verify/evidence.js");

function memoryStore() {
  const files: Record<string, string> = {};
  return {
    files,
    read: async () => ({ tip: null, files: { ...files } }),
    write: async (_snapshot: unknown, changed: Record<string, string>) => {
      Object.assign(files, changed);
      return true;
    },
  };
}

test("Ed25519 receipts are canonical, verified and stored at an immutable evidence path", async () => {
  const pair = generateKeyPairSync("ed25519");
  const key = { key_id: "fixture-key", private_key: pair.privateKey, public_key: pair.publicKey };
  const receipt = {
    schema_version: 1,
    id: "evaluation-1",
    subject_digest: "sha256:" + "a".repeat(64),
    repository: "fixture/project",
  };
  const signed = signReceipt(receipt, key);
  assert.deepEqual(signed.receipt, receipt);
  assert.deepEqual(signed.envelope, {
    algorithm: "ed25519",
    key_id: "fixture-key",
    signature: signed.envelope.signature,
    store_path: `refs/tenet/evidence/sha256:${"a".repeat(64)}/evaluation-1.json`,
  });
  assert.deepEqual(verifyReceipt({ ...signed, key }), {
    valid: true,
    evidence_state: "signed",
    backend: "ed25519",
    store_path: signed.envelope.store_path,
  });

  const store = memoryStore();
  assert.equal(await keepEvidence(store, signed), true);
  assert.equal(await keepEvidence(store, signed), true);
  assert.equal(Object.keys(store.files).length, 1);
  const path = signed.envelope.store_path.replace("refs/tenet/evidence/", "");
  assert.ok(store.files[path].includes('"algorithm":"ed25519"'));
  const different = signReceipt({ ...receipt, repository: "fixture/other" }, key);
  assert.throws(() => evidenceFiles(signed, { tip: "1", files: {
    [path]: JSON.stringify(different) + "\n",
  } }), /different content/);
});

test("Sigstore and OIDC adapters use the documented envelope backends", () => {
  for (const algorithm of ["sigstore", "oidc"] as const) {
    const key = {
      algorithm,
      key_id: `${algorithm}-fixture`,
      sign: (payload: Uint8Array) => Buffer.from("signature:" + Buffer.from(payload).length),
      verify: (payload: Uint8Array, signature: Uint8Array) =>
        Buffer.from(signature).toString() === "signature:" + payload.length,
    };
    const signed = signReceipt({
      id: algorithm,
      subject_digest: "sha256:" + "b".repeat(64),
    }, key);
    assert.equal(signed.envelope.algorithm, algorithm);
    assert.equal(verifyReceipt({ ...signed, key }).valid, true);
    const tamperedAlgorithm = algorithm === "sigstore" ? "oidc" : "sigstore";
    assert.equal(verifyReceipt({
      ...signed,
      envelope: { ...signed.envelope, algorithm: tamperedAlgorithm },
      key,
    }).valid, false);
    assert.equal(verifyReceipt({
      ...signed,
      envelope: { ...signed.envelope, key_id: "attacker-key" },
      key,
    }).valid, false);
  }
});

test("missing signing material is explicit", () => {
  assert.throws(() => signReceipt({
    id: "missing",
    subject_digest: "sha256:" + "c".repeat(64),
  }, undefined as never), /Signing key is unavailable|Signing key/);
});

test("raw keys verify against the derived key identifier", () => {
  const pair = generateKeyPairSync("ed25519");
  const signed = signReceipt({
    id: "raw-key",
    subject_digest: "sha256:" + "f".repeat(64),
  }, pair.privateKey);
  assert.equal(verifyReceipt({ ...signed, key: pair.publicKey }).valid, true);
  assert.equal(verifyReceipt({
    ...signed,
    envelope: { ...signed.envelope, key_id: "tampered" },
    key: pair.publicKey,
  }).valid, false);
  assert.equal(verifyReceipt({
    ...signed,
    envelope: { ...signed.envelope, key_id: "person-present" },
    key: pair.publicKey,
  }).valid, false);
});
