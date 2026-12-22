import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const runner = fileURLToPath(new URL("./run-tests.mjs", import.meta.url));
const runnerRoot = path.join("test", "runner");
const concurrent = readdirSync("test").sort().filter((name) => name !== "runner").map((name) => path.join("test", name));
const serial = existsSync(runnerRoot) ? [runnerRoot] : [];
const suiteTimeout = process.env.TENET_TEST_SUITE_TIMEOUT_MS ?? "3600000";
if (!/^[1-9]\d*$/.test(suiteTimeout)) throw new Error("TENET_TEST_SUITE_TIMEOUT_MS must be a positive integer");
const started = performance.now();
const batches = [
  { files: concurrent, concurrency: process.env.TENET_TEST_CONCURRENCY ?? "4" },
  { files: serial, concurrency: "1" },
];

let exit = 0;
for (const batch of batches) {
  if (!batch.files.length) continue;
  const remaining = Number(suiteTimeout) - Math.floor(performance.now() - started);
  if (remaining <= 0) {
    console.error(`Tenet test suite timed out after ${suiteTimeout} ms on ${process.platform}.`);
    process.exit(1);
  }
  const result = spawnSync(process.execPath, [runner, ...batch.files], {
    stdio: "inherit", windowsHide: true,
    env: { ...process.env, TENET_TEST_CONCURRENCY: batch.concurrency, TENET_TEST_SUITE_TIMEOUT_MS: String(remaining) },
  });
  if (result.error) throw result.error;
  if (result.signal) {
    console.error(`Tenet test runner terminated by ${result.signal} on ${process.platform}.`);
    process.exit(1);
  }
  exit ||= result.status ?? 1;
}
process.exitCode = exit;
