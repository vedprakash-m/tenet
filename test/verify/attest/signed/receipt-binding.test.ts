import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { signReceipt, verifyReceipt } from "../../../../dist/core/sign.js";

test("signed verification evidence loses verified credit when its bound claims differ", () => {
  const key = generateKeyPairSync("ed25519");
  const original = signReceipt({
    id: "evaluation-fixture",
    subject_digest: `sha256:${"a".repeat(64)}`,
    tested: { commit: "a".repeat(40) },
    repository: "fixture/project",
    pr: 7,
    tests: { passed: 1 },
  }, key.privateKey);
  const verify = (receipt: typeof original.receipt) =>
    verifyReceipt({ receipt, envelope: original.envelope, key: key.publicKey });
  assert.equal(verify(original.receipt).valid, true);
  for (const [claim, receipt] of [
    ["tested revision", { ...original.receipt, tested: { commit: "b".repeat(40) } }],
    ["repository", { ...original.receipt, repository: "fixture/other" }],
    ["pull request", { ...original.receipt, pr: 8 }],
    ["test results", { ...original.receipt, tests: { passed: 2 } }],
  ] as const) {
    const result = verify(receipt);
    assert.equal(result.valid, false, claim);
    assert.equal(result.evidence_state, "unsigned", claim);
  }
});
