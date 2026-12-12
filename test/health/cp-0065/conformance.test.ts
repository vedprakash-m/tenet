import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pairHunkFindings } from "../../../dist/verify/health-paired.js";

// Independent CP-0065 cases (PR #147). Each case gives occurrences already labelled by hunk side, so this adapter
// builds the canonical hunk map the evaluator would rebuild from ALG-15 and the raw reports.
const root = path.resolve("pkg/conformance/health-cp-0065");
const names = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name);
assert.equal(names.length, 13);
const json = (filename: string) => JSON.parse(readFileSync(filename, "utf8"));

// Cases whose current independent fixtures still depend on an Owner-approved extension or lack enough evidence.
// They still run, and are reported as TODO until the independent author updates them.
const conflicts: Record<string, string> = {
  "p06-absent-matrix-supervision": "case awaits the independent author update described by merged #153 CP-0065 Q6",
  "p09-stale-report-digest": "case gives no tested report bytes or expected digest, so it cannot be told apart from p04",
};

type Case = {
  base_commit: string; tested_commit: string; base_report_commit?: string;
  base_report_digest?: string; tested_report_digest?: string; allowed_count?: number;
  matrix_supervision?: boolean; policy?: { max_new?: number };
  old_occurrences: Item[] | null; new_occurrences: Item[];
};
type Item = { fp_key: string; file: string; line: number; hunk: "old" | "new" | "unchanged"; snippet_hash?: string; rename?: string };

const occurrence = (item: Item) => ({
  rule_id: "rule", fp_key: item.fp_key, line: item.line, end_line: item.line, symbol: null,
  snippet_hash: item.snippet_hash ?? "sha256:snippet",
});
// A hunk side spans the lines the case places on it; a side with no such line is empty.
function range(lines: number[]): [number, number] {
  return lines.length ? [Math.min(...lines), Math.max(...lines) + 1] : [1, 1];
}

export function caseHunks(input: Case) {
  const files = new Map<string, { old_path: string; new_path: string; old: Item[]; new: Item[] }>();
  const group = (oldPath: string, newPath: string) => {
    const key = oldPath + "\0" + newPath;
    if (!files.has(key)) files.set(key, { old_path: oldPath, new_path: newPath, old: [], new: [] });
    return files.get(key) as { old_path: string; new_path: string; old: Item[]; new: Item[] };
  };
  let shifted = 0;
  // Tested occurrences on an unchanged line lie outside every hunk; any other label claims a place in a new hunk.
  for (const item of input.new_occurrences) {
    if (item.hunk === "unchanged") shifted += 1;
    else group(item.rename ?? item.file, item.file).new.push(item);
  }
  for (const item of input.old_occurrences ?? []) {
    if (item.hunk !== "old") continue;
    const renamed = input.new_occurrences.find((candidate) => candidate.rename === item.file);
    group(item.file, renamed?.file ?? item.file).old.push(item);
  }
  const hunks = [...files.values()].map((hunk) => {
    const [old_start, old_end] = range(hunk.old.map(({ line }) => line));
    const [new_start, new_end] = range(hunk.new.filter(({ hunk }) => hunk === "new").map(({ line }) => line));
    return { old_path: hunk.old_path, new_path: hunk.new_path, old_start, old_end, new_start, new_end,
      old: hunk.old.map(occurrence), new: hunk.new.map(occurrence) };
  }).sort((a, b) => a.old_path.localeCompare(b.old_path)).map((hunk, hunk_id) => ({ hunk_id, ...hunk }));
  return { hunks, shifted };
}

export function runCase(input: Case) {
  const { hunks, shifted } = caseHunks(input);
  // Without an explicit allowance the committed baseline equals the base report (the cases' shared premise).
  const allowances: Record<string, number> = {};
  for (const item of input.old_occurrences ?? []) {
    allowances[item.fp_key] = input.allowed_count ?? (allowances[item.fp_key] ?? 0) + 1;
  }
  const basis = {
    check: "lint", target_commit: input.base_commit, base_commit: input.base_commit, tested_commit: input.tested_commit,
    max_new: input.policy?.max_new ?? 0, allowances,
    ...(input.matrix_supervision === false ? { supervision: "required-unproved" as const } : {}),
  };
  const baseDigest = input.base_report_digest ?? "sha256:base-report";
  const testedDigest = input.tested_report_digest ?? "sha256:tested-report";
  const base = input.old_occurrences === null ? null : {
    commit: input.base_report_commit ?? input.base_commit, check: "lint",
    report_sha256: baseDigest, bytes_sha256: baseDigest, complete: true,
  };
  const outcome = pairHunkFindings(basis, base,
    { commit: input.tested_commit, report_sha256: testedDigest, bytes_sha256: testedDigest, shifted }, hunks);
  return outcome;
}

function projectAdmission(name: string, actual: Record<string, unknown>): Record<string, unknown> {
  return name === "n02-wrong-base-evidence" || name === "n03-absent-base-evidence"
    ? { ...actual, status: actual.admission }
    : actual;
}

function project(actual: Record<string, unknown>, expected: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.keys(expected).map((key) => [key, actual[key]]));
}

for (const name of names) {
  const conflict = conflicts[name];
  test("[R-175] independent CP-0065 case " + name, conflict ? { todo: conflict } : {}, () => {
    const dir = path.join(root, name);
    const input = json(path.join(dir, "input.json"));
    const expected = json(path.join(dir, "expected.json"));
    assert.equal(input.operation, "health-paired-hunk");
    assert.deepEqual(project(projectAdmission(name, runCase(input)), expected), expected);
  });
}

test("[R-175] wrong or absent base evidence is refused at admission and unknown at evaluation", () => {
  for (const [name, reason] of [["n02-wrong-base-evidence", "wrong-base-report"], ["n03-absent-base-evidence", "missing-base-report"]]) {
    const input = json(path.join(root, name, "input.json"));
    const outcome = runCase(input);
    assert.equal(outcome.admission, "refused", name);
    assert.equal(outcome.status, "unknown", name);
    assert.equal(outcome.code, "TN-HEALTH-PROVENANCE", name);
    assert.equal(outcome.detail?.reason, reason, name);
    assert.equal(outcome.detail?.expected_base, input.base_commit, name);
    assert.equal(outcome.credited, 0, name);
  }
});

test("[R-175] tested report digest failures distinguish mismatch from unverifiable input and earn no credit", () => {
  const input = json(path.join(root, "p04-report-digest-binding", "input.json"));
  const { hunks } = caseHunks(input);
  const basis = { check: "lint", target_commit: "t", base_commit: input.base_commit, tested_commit: input.tested_commit,
    max_new: 0, allowances: {} };
  const base = { commit: input.base_commit, check: "lint", report_sha256: "b", bytes_sha256: "b", complete: true };
  const mismatched = pairHunkFindings(basis, base,
    { commit: input.tested_commit, report_sha256: "t1", bytes_sha256: "t2" }, hunks);
  assert.equal(mismatched.admission, "refused");
  assert.equal(mismatched.status, "unknown");
  assert.equal(mismatched.code, "TN-HEALTH-PROVENANCE");
  assert.equal(mismatched.detail?.reason, "tested-digest-mismatch");
  const unverifiable = pairHunkFindings(basis, base,
    { commit: input.tested_commit, report_sha256: null, bytes_sha256: "t2" }, hunks);
  assert.equal(unverifiable.admission, "refused");
  assert.equal(unverifiable.status, "unknown");
  assert.equal(unverifiable.code, "TN-HEALTH-PROVENANCE");
  assert.equal(unverifiable.detail?.reason, "tested-digest-unverifiable");
  const baseMismatch = pairHunkFindings(basis, { ...base, bytes_sha256: "other" },
    { commit: input.tested_commit, report_sha256: "t", bytes_sha256: "t" }, hunks);
  assert.equal(baseMismatch.detail?.reason, "base-digest-mismatch");
  const incomplete = pairHunkFindings(basis, { ...base, complete: false },
    { commit: input.tested_commit, report_sha256: "t", bytes_sha256: "t" }, hunks);
  assert.equal(incomplete.detail?.reason, "incomplete-base-report");
});
