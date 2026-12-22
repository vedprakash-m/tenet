import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("[AB-1] Windows verification runs runner files serially after the concurrent pool", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tenet-test-pool-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, "package.json"), '{"type":"module"}');
  const runner = fileURLToPath(new URL("../../scripts/run-windows-tests.mjs", import.meta.url));
  const files = ["test/pool-a.test.js", "test/pool-b.test.js", "test/runner/a.test.js", "test/runner/b.test.js"];
  await mkdir(path.join(root, "test/runner"), { recursive: true });
  for (const [index, filename] of files.entries()) {
    await writeFile(path.join(root, filename), `
      import { writeFile } from "node:fs/promises";
      import { setTimeout } from "node:timers/promises";
      import { test } from "node:test";
      test("fixture ${index}", async () => {
        const start = Date.now();
        await setTimeout(500);
        await writeFile("fixture-${index}.json", JSON.stringify({ parent: process.ppid, start, end: Date.now() }));
      });
    `);
  }
  const { NODE_TEST_CONTEXT: _parentTestContext, ...env } = process.env;
  const result = spawnSync(process.execPath, [runner], {
    cwd: root, encoding: "utf8", windowsHide: true,
    env: { ...env, TENET_TEST_CONCURRENCY: "4", GITHUB_STEP_SUMMARY: "" },
  });
  assert.equal(result.status, 0, result.stderr);
  const [poolA, poolB, runnerA, runnerB] = await Promise.all(files.map(async (_, index) =>
    JSON.parse(await readFile(path.join(root, `fixture-${index}.json`), "utf8"))));
  assert.equal(poolA.parent, poolB.parent);
  assert.equal(runnerA.parent, runnerB.parent);
  assert.notEqual(runnerA.parent, poolA.parent);
  assert.ok(Math.max(poolA.end, poolB.end) <= runnerA.start);
  assert.ok(runnerA.end <= runnerB.start);
});

test("[AB-1] npm test delegates Windows parallel requests to the serial runner scheduler", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tenet-test-root-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "test/runner"), { recursive: true });
  await writeFile(path.join(root, "package.json"), '{"type":"module"}');
  for (const file of ["test-entry.mjs", "run-tests.mjs", "run-windows-tests.mjs", "coverage-lcov.mjs", "test-diagnostics.mjs"]) {
    await copyFile(fileURLToPath(new URL(`../../scripts/${file}`, import.meta.url)), path.join(root, "scripts", file));
  }
  await writeFile(path.join(root, "scripts", "coverage-lcov.mjs"), "export function canonicalCoverage(value) { return value; }\n");
  for (const file of ["test/pool.test.js", "test/runner/serial.test.js"]) {
    await writeFile(path.join(root, file), `import { writeFile } from "node:fs/promises"; import { test } from "node:test"; test("fixture", async () => { await writeFile("${file.includes("runner") ? "serial" : "pool"}.txt", "done"); });`);
  }
  const { NODE_TEST_CONTEXT: _parentTestContext, ...env } = process.env;
  const result = spawnSync(process.execPath, ["scripts/test-entry.mjs"], {
    cwd: root, encoding: "utf8", windowsHide: true,
    env: { ...env, TENET_TEST_CONCURRENCY: "4", GITHUB_STEP_SUMMARY: "" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(path.join(root, "pool.txt"), "utf8"), "done");
  assert.equal(await readFile(path.join(root, "serial.txt"), "utf8"), "done");
  if (process.platform === "win32") assert.equal((result.stdout.match(/ℹ tests 1/g) ?? []).length, 2);
});

test("[AB-1] npm test forwards explicit test roots and coverage arguments unchanged", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tenet-test-entry-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await copyFile(fileURLToPath(new URL("../../scripts/test-entry.mjs", import.meta.url)), path.join(root, "scripts", "test-entry.mjs"));
  await writeFile(path.join(root, "scripts", "run-tests.mjs"), "console.log(JSON.stringify(process.argv.slice(2)));\n");
  const result = spawnSync(process.execPath, ["scripts/test-entry.mjs", "--coverage", "test/runner"], {
    cwd: root, encoding: "utf8", windowsHide: true,
    env: { ...process.env, TENET_TEST_CONCURRENCY: "4" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ["--coverage", "test/runner"]);
});
