#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { jcs, sha256, verifyReceipt } from "@vedprakash-m/tenet";

function fail(message) {
  throw new Error(message);
}

function option(name) {
  const index = process.argv.indexOf(name);
  if (index < 0 || !process.argv[index + 1]) fail(`missing ${name}`);
  return process.argv[index + 1];
}

function verifyArtifact(repository, filename) {
  const attempt = spawnSync("gh", [
    "attestation", "verify", filename, "-R", repository, "--format", "json",
  ], {
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (attempt.error) fail(`unavailable: gh attestation verify could not run: ${attempt.error.message}`);
  if (attempt.signal) fail(`unavailable: gh attestation verify stopped with signal ${attempt.signal}`);
  return attempt;
}

function verificationUnavailable(attempt) {
  const detail = (attempt.stderr || attempt.stdout).trim() || `exit ${attempt.status}`;
  fail(`unavailable: gh attestation verify failed: ${detail}`);
}

function verifiedAttestations(attempt) {
  if (attempt.status !== 0) verificationUnavailable(attempt);
  let matches;
  try { matches = JSON.parse(attempt.stdout); }
  catch { fail("unavailable: gh attestation verify returned invalid JSON"); }
  if (!Array.isArray(matches) || matches.length === 0) {
    fail("unavailable: gh attestation verify returned no verified attestations on success");
  }
  return matches;
}

const mode = process.argv[2];
if (mode === "build") {
  const repository = option("--repo");
  const commit = option("--commit");
  const runId = option("--run-id");
  const output = option("--output");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) fail("invalid repository");
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) fail("invalid commit");
  const subject = { repository, commit, run_id: runId };
  const receipt = {
    schema_version: 1,
    id: `sigstore-probe-${commit}`,
    subject_digest: `sha256:${sha256(jcs(subject))}`,
    ...subject,
  };
  writeFileSync(output, `${jcs(receipt)}\n`);
  process.stdout.write(`${jcs({ output, receipt })}\n`);
} else if (mode === "verify") {
  const repository = option("--repo");
  const filename = option("--receipt");
  const attestationFile = option("--attestation");
  const output = option("--output");
  const expected = process.argv.includes("--expect-invalid") ? "unsigned" : "signed";
  const receiptText = readFileSync(filename, "utf8");
  const receipt = JSON.parse(receiptText);
  if (receiptText !== `${jcs(receipt)}\n`) fail("receipt is not canonical LF JSON");
  const first = verifyArtifact(repository, filename);
  const signed = first.status === 0;
  let observed = [];
  if (signed) {
    observed = verifiedAttestations(first);
    const replay = verifiedAttestations(verifyArtifact(repository, filename));
    if (jcs(replay) !== jcs(observed)) {
      fail("unavailable: attestation verification changed during replay");
    }
  } else {
    // The CLI prints only the terminal error when its progress logger is disabled.
    const lines = first.stderr.trim().split(/\r?\n/);
    const subject = lines.find((line) => line.startsWith("✗ No attestations found for subject "));
    const absent = first.status === 1 &&
      (subject === undefined || subject === `✗ No attestations found for subject sha256:${sha256(receiptText)}`) &&
      lines.at(-1)?.replace(/^Error: /, "") === "no attestations found";
    if (expected !== "unsigned" || !absent) verificationUnavailable(first);
  }
  if (readFileSync(filename, "utf8") !== receiptText) fail("unavailable: receipt changed during verification");
  const attestationDigest = `sha256:${sha256(jcs(observed))}`;
  const envelope = {
    algorithm: "sigstore",
    key_id: `github-attestation:${repository}`,
    signature: Buffer.from(attestationDigest).toString("base64"),
    store_path: `refs/tenet/evidence/${receipt.subject_digest}/${receipt.id}.json`,
  };
  const key = {
    algorithm: "sigstore",
    key_id: envelope.key_id,
    verify(payload, signature) {
      return signed && Buffer.from(signature).toString() === attestationDigest &&
        Buffer.from(payload).toString() === jcs(receipt);
    },
  };
  const verification = verifyReceipt({ receipt, envelope, key });
  if (verification.evidence_state !== expected) {
    fail(`expected ${expected}, received ${verification.evidence_state}`);
  }
  if (expected === "signed") {
    writeFileSync(attestationFile, `${jcs(observed)}\n`);
  }
  const evidence = {
    schema_version: 1,
    repository,
    receipt,
    envelope,
    attestation_sha256: attestationDigest,
    verification,
  };
  writeFileSync(output, `${jcs(evidence)}\n`);
  process.stdout.write(`${jcs(evidence)}\n`);
} else {
  fail("usage: sigstore-probe.mjs build|verify ...");
}
