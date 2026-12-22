import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { canonicalCoverage } from "./coverage-lcov.mjs";

const root = process.cwd();
const healthDirectory = path.join(root, ".tenet", "health");
const suitePath = path.join(root, ".tenet", "health-suite-time.json");
const coverage = process.argv.includes("--coverage");
const roots = process.argv.slice(2).filter((argument) => argument !== "--coverage");
if (process.platform === "win32" && roots.length === 0 && Number(process.env.TENET_TEST_CONCURRENCY) > 1) {
  const scheduler = fileURLToPath(new URL("./run-windows-tests.mjs", import.meta.url));
  const child = spawnSync(process.execPath, [scheduler], { cwd: root, stdio: "inherit", windowsHide: true });
  if (child.error) throw child.error;
  if (child.signal) console.error(`Tenet test runner terminated by ${child.signal} on ${process.platform}.`);
  process.exit(child.status ?? 1);
}
if (roots.length === 0) roots.push("test");
const testTimeoutMs = positiveInteger(
  process.env.TENET_TEST_TIMEOUT_MS,
  600_000,
  "TENET_TEST_TIMEOUT_MS",
);
const suiteTimeoutMs = positiveInteger(
  process.env.TENET_TEST_SUITE_TIMEOUT_MS,
  3_600_000,
  "TENET_TEST_SUITE_TIMEOUT_MS",
);
const testConcurrency = positiveInteger(
  process.env.TENET_TEST_CONCURRENCY,
  1,
  "TENET_TEST_CONCURRENCY",
);
const diagnose = process.env.TENET_TEST_DIAGNOSTICS === "1" || process.platform === "win32";
const diagnosticsReporter = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "test-diagnostics.mjs",
);

function positiveInteger(value, fallback, name) {
  if (value === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(value)) {
    throw new Error(`${name} must be a positive integer`);
  }
  return Number(value);
}

const files = [];
function visit(filename) {
  const stat = statSync(filename);
  if (stat.isDirectory()) {
    for (const name of readdirSync(filename).sort()) visit(path.join(filename, name));
  } else if (/\.test\.[jt]s$/.test(filename)) {
    files.push(filename);
  }
}
for (const rootEntry of roots.sort()) visit(rootEntry);
if (files.length === 0) {
  throw new Error(`no test files found under: ${roots.join(", ")}`);
}

mkdirSync(healthDirectory, { recursive: true });
const rawCoverage = path.join(healthDirectory, ".coverage.raw.lcov");
const nodeArgs = [
  "--test",
  `--test-concurrency=${testConcurrency}`,
  `--test-timeout=${testTimeoutMs}`,
];
if (coverage) {
  nodeArgs.push(
    "--enable-source-maps",
    "--experimental-test-coverage",
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    "--test-reporter=lcov",
    `--test-reporter-destination=${rawCoverage}`,
  );
} else if (diagnose) {
  nodeArgs.push(
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    `--test-reporter=${pathToFileURL(diagnosticsReporter).href}`,
    "--test-reporter-destination=stderr",
  );
}
nodeArgs.push(...files);

const started = performance.now();
const childResult = await runTestProcess(nodeArgs);
const suiteTimeMs = Math.round(performance.now() - started);
if (childResult.timedOut) {
  console.error(
    `Tenet test suite timed out after ${suiteTimeoutMs} ms on ${process.platform}; any recent TENET TEST START/END lines identify the affected tests.`,
  );
  process.exit(1);
}

if (!coverage && process.env.GITHUB_STEP_SUMMARY) {
  writeFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `\nSuite time (${process.platform}): ${suiteTimeMs} ms\n`,
    { flag: "a" },
  );
}

if (coverage) {
  const normalized = canonicalCoverage(readFileSync(rawCoverage, "utf8"));
  writeFileSync(path.join(healthDirectory, "coverage.lcov"), normalized);
  writeFileSync(
    suitePath,
    `${JSON.stringify({ schema_version: 1, suite_time_ms: suiteTimeMs }, null, 2)}\n`,
  );
  rmSync(rawCoverage, { force: true });
}

if (childResult.signal) {
  console.error(`Tenet test runner terminated by ${childResult.signal} on ${process.platform}.`);
}
process.exitCode = childResult.status ?? 1;

async function runTestProcess(args) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    stdio: "inherit",
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  let timedOut = false;
  let terminationError;
  const result = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (status, signal) => resolve({ status, signal }));
  });
  let signalError;
  const signalHandlers = [];
  if (process.platform !== "win32") {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      const handler = () => {
        try {
          terminateProcessTree(child, signal);
        } catch (error) {
          signalError = error;
        }
      };
      signalHandlers.push([signal, handler]);
      process.on(signal, handler);
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      terminateProcessTree(child);
    } catch (error) {
      terminationError = error;
      child.kill("SIGKILL");
    }
  }, suiteTimeoutMs);
  let outcome;
  try {
    outcome = await result;
  } finally {
    clearTimeout(timer);
    for (const [signal, handler] of signalHandlers) {
      process.removeListener(signal, handler);
    }
  }
  if (signalError) throw signalError;
  if (terminationError) throw terminationError;
  return { ...outcome, timedOut };
}

function terminateProcessTree(child, signal = "SIGKILL") {
  if (!child.pid) throw new Error("cannot terminate test process without a pid");
  if (process.platform !== "win32") {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch (error) {
      if (error?.code !== "ESRCH") throw error;
      return;
    }
  }

  const killed = spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (killed.error) throw killed.error;
  if (killed.status !== 0) {
    const detail = `${killed.stdout}${killed.stderr}`.trim();
    throw new Error(
      `taskkill exited ${killed.status ?? "without status"} while terminating test process ${child.pid}${detail ? `: ${detail}` : ""}`,
    );
  }
}
