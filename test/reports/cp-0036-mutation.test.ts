import assert from "node:assert/strict";
import test from "node:test";

// npm test builds dist once before any test runs.
const { readMutationReport, describeMutation, countProblems } = await import("../../dist/reports/mutation.js");

const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const report = (mutants: unknown[], file = "src/a.ts") =>
  bytes({ schemaVersion: "1", thresholds: { high: 80, low: 60 }, files: { [file]: { mutants } } });
const mutant = (id: number, status: string, killedBy?: string[]) => ({ id: String(id), status, ...(killedBy ? { killedBy } : {}) });
const malformed = { code: "TN-REPORT-MALFORMED" };

test("counts use the evidence §1 names and never turn a missing count into zero", () => {
  const summary = readMutationReport(report([
    mutant(1, "Killed", ["t1", "t2"]), mutant(2, "Killed", ["t2"]), mutant(3, "Survived"),
    mutant(4, "Timeout"), mutant(5, "CompileError"), mutant(6, "RuntimeError"),
    mutant(7, "Ignored"), mutant(8, "NoCoverage"),
  ]));
  assert.deepEqual(summary.counts, {
    generated: 8, executed: 4, killed: 2, survived: 1, invalid: 2, timed_out: 1, excluded: 1, "x-no_coverage": 1,
  });
  assert.deepEqual(summary.catching_tests, { value: 2, unit: "test case" });
  const shown = describeMutation(summary).join("\n");
  assert.match(shown, /^eligible: unknown$/m);
  assert.match(shown, /^equivalent: unknown$/m);
  assert.match(shown, /^killed: 2$/m);
  assert.match(shown, /^catching_tests: 2 \(unit: test case\)$/m);
});

test("unfinished runs and unattributed kills stay unknown", () => {
  const pending = readMutationReport(report([mutant(1, "Killed", ["t"]), mutant(2, "Pending")]));
  assert.deepEqual(pending.counts, { generated: 2, invalid: 0, excluded: 0, "x-no_coverage": 0, "x-pending": 1 });
  assert.equal(pending.catching_tests, undefined);
  const unattributed = readMutationReport(report([mutant(1, "Killed")]));
  assert.equal(unattributed.catching_tests, undefined);
  assert.match(describeMutation(unattributed).join("\n"), /^catching_tests: unknown$/m);
});

test("refuses hostile reports", () => {
  for (const file of ["../a.ts", "/etc/passwd", "C:\\a.ts", "src/../../a.ts"]) {
    assert.throws(() => readMutationReport(report([], file)), malformed, file);
  }
  assert.throws(() => readMutationReport(report([mutant(1, "Killed"), mutant(1, "Survived")])), malformed);
  assert.throws(() => readMutationReport(report([mutant(1, "Exploded")])), malformed);
  assert.throws(() => readMutationReport(bytes({ schemaVersion: "1" })), malformed);
  assert.throws(() => readMutationReport(Buffer.from("[".repeat(100_000) + "]".repeat(100_000))), malformed);
  let deep: unknown = 1;
  for (let level = 0; level < 70; level += 1) deep = { deep };
  assert.throws(() => readMutationReport(bytes({ schemaVersion: "1", files: {}, config: deep })), malformed);
  assert.throws(() => readMutationReport(report(Array.from({ length: 20_001 }, (_, id) => mutant(id, "Survived")))), malformed);
  assert.throws(() => readMutationReport(bytes({
    schemaVersion: "1", files: { "a.ts": { mutants: [] }, "./a.ts": { mutants: [] } },
  })), malformed);
});

test("names counts that do not add up", () => {
  assert.deepEqual(countProblems({ generated: 3, executed: 2, killed: 1, survived: 1, timed_out: 0 }), []);
  assert.deepEqual(countProblems({ killed: 5 }), []);
  assert.equal(countProblems({ generated: 1, executed: 2 }).length, 1);
  assert.equal(countProblems({ executed: 2, killed: 2, survived: 1 }).length, 1);
  assert.equal(countProblems({ generated: 2, invalid: 2, excluded: 1 }).length, 1);
});

test("names an execution breakdown that falls short when every part is known", () => {
  assert.deepEqual(countProblems({ generated: 4, executed: 4, killed: 1, survived: 1, timed_out: 0 }), [
    "counts do not add up: killed + survived + timed_out is less than executed",
  ]);
  assert.deepEqual(countProblems({ executed: 4, killed: 1, survived: 1 }), []);
});
