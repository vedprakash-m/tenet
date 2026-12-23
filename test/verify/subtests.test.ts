import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { itemResults, readReport } from "../../dist/reports/index.js";
import type { DeclaredTag, TestReport } from "../../dist/reports/types.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const declaration: DeclaredTag = {
  tag: "AB-2", file: "parent.test.ts", line: 1, name: "parent with children",
  raw_name: "[AB-2] parent with children", authorship: "written-here", via_describe: false,
};

function junit(children: string[], tests = children.length, name = "[AB-2] parent with children"): string {
  return `<testsuites><testsuite name="${name}" tests="${tests}">${children.join("")}</testsuite></testsuites>`;
}

function child(name: string, status: "pass" | "fail" | "skip" = "pass"): string {
  const outcome = status === "fail" ? "<failure>failed</failure>" : status === "skip" ? "<skipped/>" : "";
  return `<testcase name="${name}" classname="[AB-2] parent with children">${outcome}</testcase>`;
}

async function report(xml: string): Promise<TestReport> {
  const repo = await tmpRepo("subtest-report");
  try {
    await repo.write("report.xml", xml);
    return readReport("junit", "report.xml", { cwd: repo.path });
  } finally {
    await repo.cleanup();
  }
}

function item(report: TestReport | TestReport[]) {
  return itemResults([{ id: "AB-2" }], report, { acceptance: { "AB-2": [declaration] } })[0];
}

test("A15: all children under a tagged node:test parent confirm the item", async () => {
  const actual = item(await report(junit([child("one"), child("two")])));
  assert.equal(actual?.result, "passed");
  assert.equal(actual?.coverage, "confirmed");
  assert.deepEqual(actual?.tests, { expected: 1, passed: 2, failed: 0, skipped: 0, not_run: 0 });
  assert.deepEqual(actual?.names, ["[AB-2] parent with children > one", "[AB-2] parent with children > two"]);
});

test("A15: one skipped child prevents passing even when another child passes", async () => {
  const actual = item(await report(junit([child("one"), child("two", "skip")])));
  assert.equal(actual?.result, "skipped");
  assert.equal(actual?.coverage, "confirmed");
  assert.deepEqual(actual?.tests, { expected: 1, passed: 1, failed: 0, skipped: 1, not_run: 0 });
});

test("A15: a failed child fails the tagged parent", async () => {
  const actual = item(await report(junit([child("one"), child("two", "fail")])));
  assert.equal(actual?.result, "failed");
  assert.equal(actual?.coverage, "confirmed");
  assert.deepEqual(actual?.first_failure, { full_name: "[AB-2] parent with children > two", status: "fail" });
});

test("A15: missing children never pass even when a reported child passes", async () => {
  const actual = item(await report(junit([child("one")], 2)));
  assert.equal(actual?.result, "not-run");
  assert.equal(actual?.coverage, "not-confirmed");
  assert.deepEqual(actual?.tests, { expected: 1, passed: 1, failed: 0, skipped: 0, not_run: 1 });
});

test("A15: an empty tagged suite and an unrelated suite never pass", async () => {
  const empty = item(await report(junit([], 2)));
  assert.equal(empty?.result, "not-run");
  assert.equal(empty?.coverage, "not-confirmed");
  const unrelated = item(await report(junit([child("one")], 1, "unrelated")));
  assert.equal(unrelated?.result, "not-run");
  assert.equal(unrelated?.coverage, "not-confirmed");
});

test("A15: direct case matching still works without parent-suite children", async () => {
  const direct = `<testcase name="[AB-2] parent with children" classname="direct"/>`;
  const actual = item(await report(`<testsuites><testsuite name="unrelated" tests="1">${direct}</testsuite></testsuites>`));
  assert.equal(actual?.result, "passed");
  assert.deepEqual(actual?.names, ["direct > [AB-2] parent with children"]);
});

test("A15: a parent case cannot hide a skipped child in its matching suite", async () => {
  const direct = `<testcase name="[AB-2] parent with children" classname="direct"/>`;
  const actual = item(await report(junit([direct, child("one", "skip")], 1)));
  assert.equal(actual?.result, "skipped");
  assert.deepEqual(actual?.names, ["[AB-2] parent with children > one"]);
});

test("A15: nested children are counted under their tagged parent", async () => {
  const nested = `<testsuite name="inner" tests="2">${child("one")}${child("two", "skip")}</testsuite>`;
  const actual = item(await report(junit([nested], 2)));
  assert.equal(actual?.result, "skipped");
  assert.deepEqual(actual?.tests, { expected: 1, passed: 1, failed: 0, skipped: 1, not_run: 0 });
});

test("A15: matrix shards complete a suite without double-counting children", async () => {
  const repo = await tmpRepo("subtest-matrix");
  try {
    await repo.write("a.xml", junit([child("one")], 1));
    await repo.write("b.xml", junit([child("two")], 1));
    const actual = item(readReport("junit", ["a.xml", "b.xml"], { cwd: repo.path }));
    assert.equal(actual?.result, "passed");
    assert.deepEqual(actual?.tests, { expected: 1, passed: 2, failed: 0, skipped: 0, not_run: 0 });
  } finally {
    await repo.cleanup();
  }
});

test("A15: a missing child in a second merged report cannot be hidden by the first", async () => {
  const repo = await tmpRepo("subtest-missing-merged");
  try {
    await repo.write("a.xml", junit([child("one"), child("two")], 2));
    await repo.write("b.xml", junit([child("one")], 2));
    const actual = item(readReport("junit", ["a.xml", "b.xml"], { cwd: repo.path }));
    assert.equal(actual?.result, "not-run");
    assert.equal(actual?.coverage, "not-confirmed");
  } finally {
    await repo.cleanup();
  }
});

test("A15: separate report occurrences must each contain their declared children", async () => {
  const first = await report(junit([child("one"), child("two")], 2));
  const second = await report(junit([child("one")], 2));
  const actual = item([first, second]);
  assert.equal(actual?.result, "not-run");
  assert.equal(actual?.coverage, "not-confirmed");
});

test("A15: an empty second matching suite cannot borrow children from another report", async () => {
  const first = await report(junit([child("one"), child("two")], 2));
  const second = await report(junit([], 0));
  const actual = item([first, second]);
  assert.equal(actual?.result, "not-run");
  assert.equal(actual?.coverage, "not-confirmed");
});

test("A15: real node:test JUnit reports only children under the tagged parent suite", async () => {
  const repo = await tmpRepo("subtest-real-node");
  try {
    await repo.write("parent.test.mjs", [
      'import test from "node:test";',
      'test("[AB-2] parent with children", async (t) => {',
      '  await t.test("one", () => {});',
      '  await t.test("two", () => {});',
      "});",
    ].join("\n"));
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, [
      "--test", "--test-reporter=junit", "--test-reporter-destination=report.xml", "parent.test.mjs",
    ], { cwd: repo.path, env, encoding: "utf8", windowsHide: true });
    assert.equal(run.status, 0, run.stderr);
    const actual = item(readReport("junit", "report.xml", { cwd: repo.path }));
    assert.equal(actual?.names.length, 2);
    assert.equal(actual?.result, "passed");
    assert.deepEqual(actual?.tests, { expected: 1, passed: 2, failed: 0, skipped: 0, not_run: 0 });
  } finally {
    await repo.cleanup();
  }
});
