import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const probe = fileURLToPath(new URL(
  "../../tenet/packets/CP-0046-signed-evidence-and-the-two-job-verifier/evidence/sigstore-probe.mjs",
  import.meta.url,
));

function tamperProbe(t: import("node:test").TestContext) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "tenet-sigstore-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const receipt = path.join(directory, "receipt.json");
  const output = path.join(directory, "result.json");
  const repo = "example/synthetic";
  const options = {
    cwd: directory,
    encoding: "utf8" as const,
    env: { PATH: directory, SystemRoot: process.env.SystemRoot },
  };
  const build = spawnSync(process.execPath, [
    probe, "build", "--repo", repo, "--commit", "a".repeat(40), "--run-id", "123", "--output", receipt,
  ], options);
  assert.equal(build.status, 0, build.stderr);

  const verify = (expectInvalid = true) => spawnSync(process.execPath, [
    probe, "verify", "--repo", repo, "--receipt", receipt,
    "--attestation", path.join(directory, "attestation.json"), "--output", output,
    ...(expectInvalid ? ["--expect-invalid"] : []),
  ], options);
  return { directory, output, verify };
}

test("the Sigstore probe reports an unavailable verifier during the tamper check", (t) => {
  const { output, verify: run } = tamperProbe(t);
  const verify = run();
  assert.equal(verify.status, 1, verify.stdout);
  assert.match(verify.stderr, /gh attestation verify could not run: .*ENOENT/);
  assert.equal(existsSync(output), false);
});

test("the Sigstore probe distinguishes an unavailable API from an unattested digest", (t) => {
  const { directory, output, verify } = tamperProbe(t);
  const gh = path.join(directory, process.platform === "win32" ? "gh.exe" : "gh");
  const script = path.join(directory, "attestation");
  copyFileSync(process.execPath, gh);
  writeFileSync(script, 'console.error("HTTP 403: Resource not accessible"); process.exitCode = 1;\n');

  const unavailable = verify();
  assert.equal(unavailable.status, 1, unavailable.stdout);
  assert.match(unavailable.stderr, /unavailable:.*HTTP 403: Resource not accessible/);
  assert.equal(existsSync(output), false);

  writeFileSync(script, [
    `console.error("✗ No attestations found for subject sha256:${"0".repeat(64)}");`,
    'console.error("\\nError: no attestations found");',
    'process.exitCode = 1;',
  ].join("\n"));
  const unrelated = verify();
  assert.equal(unrelated.status, 1, unrelated.stdout);
  assert.match(unrelated.stderr, /unavailable: gh attestation verify failed/);
  assert.equal(existsSync(output), false);

  writeFileSync(script, [
    'const { createHash } = require("node:crypto");',
    'const { readFileSync } = require("node:fs");',
    'const digest = createHash("sha256").update(readFileSync(process.argv[3])).digest("hex");',
    'console.error("✗ No attestations found for subject sha256:" + digest);',
    'console.error("\\nError: no attestations found");',
    'process.exitCode = 1;',
  ].join("\n"));
  const unsigned = verify();
  assert.equal(unsigned.status, 0, unsigned.stderr);
  assert.equal(JSON.parse(readFileSync(output, "utf8")).verification.evidence_state, "unsigned");

  writeFileSync(script, 'console.log(JSON.stringify([{ verificationResult: {} }]));\n');
  const signed = verify(false);
  assert.equal(signed.status, 0, signed.stderr);
  assert.equal(JSON.parse(readFileSync(output, "utf8")).verification.evidence_state, "signed");
});
