import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("[AB-1] Windows verification runs runner files serially after the concurrent pool", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tenet-test-pool-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, "package.json"), '{"type":"module"}');
  const runner = fileURLToPath(new URL("../../scripts/run-tests.mjs", import.meta.url));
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
  if (process.platform === "win32") {
    assert.equal(runnerA.parent, runnerB.parent);
    assert.notEqual(runnerA.parent, poolA.parent);
    assert.ok(Math.max(poolA.end, poolB.end) <= runnerA.start);
    assert.ok(runnerA.end <= runnerB.start);
  } else {
    assert.equal(runnerA.parent, poolA.parent);
    assert.equal(runnerB.parent, poolA.parent);
  }
});
