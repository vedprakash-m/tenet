import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const { executeCommand } = await import("../../dist/verify/run-checks.js");

test("a check that times out returns even when a background program keeps its output open", { timeout: 60_000 }, async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "tenet-check-timeout-"));
  // The background program leaves the check's process group, so stopping the check does not stop it.
  await writeFile(path.join(cwd, "check.mjs"), `import { spawn } from "node:child_process";
spawn(process.execPath, ["left.mjs"], { stdio: "inherit", detached: true, windowsHide: true }).unref();
`);
  await writeFile(path.join(cwd, "left.mjs"), `import { writeFileSync } from "node:fs";
writeFileSync("left.pid", String(process.pid));
setTimeout(() => {}, 45_000);
`);
  let left = 0;
  try {
    const running = executeCommand("node check.mjs", { cwd, timeoutMs: 4_000, ci: false });
    const result = await Promise.race([running, delay(25_000, null, { ref: false })]);
    left = Number(await readFile(path.join(cwd, "left.pid"), "utf8"));
    assert.doesNotThrow(() => process.kill(left, 0), "the background program is still running");
    assert.ok(result, "the check is still waiting long after its time limit");
    assert.equal(result.timedOut, true);
  } finally {
    left ||= Number(await readFile(path.join(cwd, "left.pid"), "utf8").catch(() => "0"));
    if (left > 0) try { process.kill(left, "SIGKILL"); } catch { /* already gone */ }
    await rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
