import assert from "node:assert/strict";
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

function item(report: TestReport) {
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

test("A15: direct case matching still wins over a parent suite", async () => {
  const direct = `<testcase name="[AB-2] parent with children" classname="direct"/>`;
  const actual = item(await report(junit([direct, child("one", "skip")], 2)));
  assert.equal(actual?.result, "passed");
  assert.deepEqual(actual?.names, ["direct > [AB-2] parent with children"]);
});
