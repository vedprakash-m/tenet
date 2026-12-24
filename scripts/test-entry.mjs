import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const script = args.length === 0 && Number(process.env.TENET_TEST_CONCURRENCY) > 1
  ? "run-test-batches.mjs"
  : "run-tests.mjs";
const child = spawnSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), ...args], {
  cwd: process.cwd(), stdio: "inherit", windowsHide: true,
});
if (child.error) throw child.error;
if (child.signal) console.error(`Tenet test runner terminated by ${child.signal} on ${process.platform}.`);
process.exitCode = child.status ?? 1;
