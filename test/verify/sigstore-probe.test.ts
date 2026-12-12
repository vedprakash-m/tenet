import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const probe = fileURLToPath(new URL(
  "../../tenet/packets/CP-0046-signed-evidence-and-the-two-job-verifier/evidence/sigstore-probe.mjs",
  import.meta.url,
));

test("the Sigstore probe reports an unavailable verifier during the tamper check", (t) => {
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

  const verify = spawnSync(process.execPath, [
    probe, "verify", "--repo", repo, "--receipt", receipt,
    "--attestation", path.join(directory, "attestation.json"), "--output", output, "--expect-invalid",
  ], options);
  assert.equal(verify.status, 1, verify.stdout);
  assert.match(verify.stderr, /gh attestation verify could not run: .*ENOENT/);
  assert.equal(existsSync(output), false);
});
