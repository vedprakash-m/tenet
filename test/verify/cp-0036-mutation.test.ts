import assert from "node:assert/strict";
import { cp, readFile, truncate } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { run } from "../../dist/cli.js";
import { sha256 } from "../../dist/core/hash.js";
import { validate } from "../../dist/core/schema.js";
import { GitRecords } from "../../dist/verify/records.js";
import { decodeBundle } from "../../dist/verify/bundle.js";
import { record } from "../../dist/verify/record.js";
import { runChecks } from "../../dist/verify/run-checks.js";
import { mutationReport } from "../../dist/verify/mutation-evidence.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const at = "2026-12-24T01:00:00Z";
const policy = (check: Record<string, unknown>) => ({
  standard: "0.1.1", level: "observe", paths: { records: "tenet" }, specs: { id_prefix: "R" }, checks: { mutate: check },
});
const mutation = (status = "Killed", killedBy: string[] | undefined = ["a", "b"]) => ({
  schemaVersion: "1", files: { "src/a.ts": { mutants: [{ id: "1", status, ...(killedBy ? { killedBy } : {}) }] } },
});
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const mutationCheck = { run: "mutation-tool", report: "mutation", dimension: "functional" };
let bundle = 0;

async function fixture(t: test.TestContext) {
  const repo = await tmpRepo("categories-recorder");
  const origin = await tmpRepo("categories-origin");
  t.after(repo.cleanup);
  t.after(origin.cleanup);
  origin.git(["config", "receive.denyCurrentBranch", "ignore"]);
  repo.git(["remote", "add", "origin", origin.path]);
  await repo.write("tenet.yaml", "standard: 0.1.1\nlevel: observe\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("src/a.ts", "export const a = 1;\n");
  await repo.write("test/feature.test.ts", 'test("[AB-1] passes", () => {});\n');
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "change"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  return { repo, base, head, store: new GitRecords(repo.path) };
}

async function produced(input: Awaited<ReturnType<typeof fixture>>, check: Record<string, unknown>, raw?: Buffer, stdout?: Buffer) {
  const tested = { commit: input.head, head: input.head, base: input.base, kind: "head" as const };
  const data = await runChecks(policy(check) as never, {
    cwd: input.repo.path, repository: "fixture/checkout", tested,
    run: { id: "42", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
    directory: `.tenet/test-bundle-${++bundle}`,
  }, { execute: async () => ({ exitCode: 0, stdout: stdout ?? Buffer.alloc(0), timedOut: false }) } as never);
  if (raw) assert.deepEqual(data.files.get("reports/mutate.json"), raw);
  return data;
}

async function recorded(input: Awaited<ReturnType<typeof fixture>>, check: Record<string, unknown>, raw: Buffer, forged = false) {
  const data = await produced(input, check, raw);
  if (forged) {
    const manifest = JSON.parse(data.files.get("bundle.json")!.toString());
    manifest.checks[0]["x-mutation"] = { mutation_counts: { generated: 99 }, catching_tests: { value: 99, unit: "test case" } };
    data.files.set("bundle.json", bytes(manifest));
  }

  const run = { id: "42", attempt: 1, workflow: "Tenet tests", head: input.head, repository: "fixture/checkout", startedAt: at };
  const pr = { number: 1, head: input.head, base: input.base, body: "", title: "Plain" };
  return record({ kind: "workflow_run", repository: "fixture/checkout", run, pulls: [1], base: input.base }, {
    check: async () => ({ findings: [], summary: { errors: 0, warnings: 0, advises: 0 } }),
    touched: async () => [], deltas: async () => [], policy: async () => policy(check), verifyLock: async () => {},
    specification: async () => ({ blessed: true, requirements: [], blessings_changed: [] }),
  } as never, {
    cwd: input.repo.path, now: () => new Date(at), version: "0.4.5", render: () => "card",
    policyBlob: async () => input.base, checkout: async () => ({ cwd: input.repo.path, stale: false, close: async () => {} }),
    forge: { getPullRequest: async () => pr, downloadBundles: async () => ({ total: 1, missing: 0, bundles: [data] }),
      upsertCheckRun: async () => {} }, records: input.store,
  } as never);
}

async function mixed(input: Awaited<ReturnType<typeof fixture>>, base: Record<string, Record<string, unknown>>,
  head = base, mutationOutcome = "success") {
  const xml = Buffer.from('<testsuite><testcase name="[AB-1] passes"/></testsuite>');
  const raw = bytes(mutation());
  const checks = [
    ...(base.unit || head.unit ? [{ name: "unit", exit_code: 0, outcome: "success", duration_ms: 1,
      report: base.unit?.report === "none" ? "none" : "reports/unit.xml",
      report_sha256: sha256(base.unit?.report === "none" ? Buffer.alloc(0) : xml), inputs: [],
      "x-report-kind": head.unit?.report ?? base.unit?.report,
      ...(!base.unit ? { "x-proposed": true } : {}) }] : []),
    { name: "mutate", exit_code: mutationOutcome === "timeout" ? null : 0, outcome: mutationOutcome, duration_ms: 1,
      report: "reports/mutate.json", report_sha256: sha256(raw), inputs: [], "x-report-kind": "mutation" },
  ];
  const data = decodeBundle(new Map([
    ["bundle.json", bytes({ schema_version: 1, "x-repository": "fixture/checkout",
      run: { id: "42", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
      tested: { commit: input.head, head: input.head, base: input.base, kind: "head" }, checks })],
    ["reports/unit.xml", xml], ["reports/mutate.json", raw],
  ]));
  const run = { id: "42", attempt: 1, workflow: "Tenet tests", head: input.head, repository: "fixture/checkout", startedAt: at };
  const pr = { number: 1, head: input.head, base: input.base, body: "## Acceptance\n- [AB-1] passes", title: "Plain" };
  const configured = (checks: Record<string, Record<string, unknown>>) => ({ ...policy(mutationCheck), checks });
  return record({ kind: "workflow_run", repository: "fixture/checkout", run, pulls: [1], base: input.base }, {
    check: async () => ({ findings: [], summary: { errors: 0, warnings: 0, advises: 0 } }), touched: async () => [], deltas: async () => [],
    policy: async (ref: string) => configured(ref === input.base ? base : head), verifyLock: async () => {},
    specification: async () => ({ blessed: true, requirements: [], blessings_changed: [] }),
  } as never, {
    cwd: input.repo.path, now: () => new Date(at), version: "0.4.5", render: () => "card",
    policyBlob: async () => input.base, checkout: async () => ({ cwd: input.repo.path, stale: false, close: async () => {} }),
    forge: { getPullRequest: async () => pr, downloadBundles: async () => ({ total: 1, missing: 0, bundles: [data] }),
      upsertCheckRun: async () => {} }, records: input.store,
  } as never);
}

test("[AB-1] opt-in policy names check dimensions and methods without changing legacy checks", () => {
  assert.equal(validate("tenet-yaml", policy(mutationCheck)).ok, true);
  assert.equal(validate("tenet-yaml", policy({ ...mutationCheck, dimension: "x-custom", method: "mutation" })).ok, true);
  assert.equal(validate("tenet-yaml", policy({ run: "npm test", report: "junit" })).ok, true);
  assert.equal(validate("tenet-yaml", policy({ ...mutationCheck, dimension: "wrong" })).ok, false);
  assert.equal(validate("tenet-yaml", policy({ run: "mutation-tool", report: "mutation" })).ok, false);
  assert.equal(validate("tenet-yaml", policy({ ...mutationCheck, method: "unit" })).ok, false);
  assert.equal(validate("tenet-yaml", policy({ ...mutationCheck, matrix: { mode: "matrix-agree", shards: [{ id: "a", job: "test" }] } })).ok, false);
});

test("[AB-2] raw mutation reports are re-read by the real recorder and never invent test totals", async (t) => {
  const input = await fixture(t);
  const raw = bytes(mutation());
  await input.repo.write(".tenet/reports/mutate.json", raw);
  const result = await recorded(input, mutationCheck, raw);
  assert.equal(result.conclusion, "neutral");
  assert.equal(result.wrote, true);
  assert.deepEqual(result.card.tests, { report: "missing", total: 0, passed: 0, failed: 0, skipped: 0, failing: [] });
  const entry = (result.card as never as { "x-mutation": Array<{ check: string; dimension: string; evidence: Record<string, unknown> }> })["x-mutation"]?.[0];
  assert.equal(entry?.check, "mutate");
  assert.equal(entry?.dimension, "functional");
  assert.equal(entry?.evidence.kind, "x-mutation");
  assert.equal(entry?.evidence.method, "mutation");
  assert.equal(entry?.evidence.result, "unknown");
  assert.deepEqual(entry?.evidence.payload, { mutation_counts: {
    generated: 1, executed: 1, killed: 1, survived: 0, timed_out: 0, invalid: 0, excluded: 0, "x-no_coverage": 0,
  }, catching_tests: { value: 2, unit: "test case" }, report_digest: "sha256:" + sha256(raw) });
  assert.equal(validate("evidence", entry?.evidence).ok, true);
  assert.equal(validate("proof-card", { ...result.card, "x-mutation": [{ ...entry, evidence: { ...entry?.evidence, kind: undefined } }] }).ok, false);
  const snapshot = await input.store.read([`proof/pr-1/${result.card.evaluation_id}/42-1.json`]);
  assert.ok(Object.values(snapshot.files).some((value) => value.includes("x-mutation")));
});

test("[AB-3] mutation stdout is captured and partial counts never become zero", async (t) => {
  const input = await fixture(t);
  const raw = bytes({ schemaVersion: "1", files: { "src/a.ts": { mutants: [
    { id: "1", status: "Killed", killedBy: ["a"] }, { id: "2", status: "Pending" },
  ] } } });
  const data = await produced(input, { ...mutationCheck, report_from: "stdout" }, raw, raw);
  assert.equal(data.bundle.checks[0]?.outcome, "success");
  assert.deepEqual(data.files.get("reports/mutate.json"), raw);
  const result = await recorded(input, mutationCheck, raw);
  const entry = (result.card as never as { "x-mutation": Array<{ evidence: { result: string; payload: Record<string, unknown> } }> })["x-mutation"]?.[0];
  assert.ok(entry);
  assert.equal(entry.evidence.result, "inconclusive");
  assert.equal((entry.evidence.payload.mutation_counts as Record<string, unknown>).executed, undefined);
  assert.equal(entry.evidence.payload.catching_tests, undefined);
});

test("[AB-4] malformed mutation data is advisory and does not fail a successful process", async (t) => {
  const input = await fixture(t);
  const raw = Buffer.from("{broken");
  await input.repo.write(".tenet/reports/mutate.json", raw);
  const data = await produced(input, mutationCheck, raw);
  assert.equal(data.bundle.checks[0]?.outcome, "success");
  assert.equal((data.bundle.checks[0] as Record<string, unknown>)["x-mutation-diagnostic"], "TN-REPORT-MALFORMED");
  const result = await recorded(input, mutationCheck, raw);
  assert.equal(result.conclusion, "neutral");
  assert.equal(result.card.tests.total, 0);
  assert.ok(result.card.why.some(({ text }) => text.includes("TN-REPORT-MALFORMED")));
  assert.equal((result.card as never as { "x-mutation"?: unknown })["x-mutation"], undefined);
});

test("[AB-5] x-mutation evidence validates its payload explicitly without relaxing measurement", () => {
  const base = { subject: { kind: "change", digest: "sha256:" + "a".repeat(64) }, claims: [], kind: "x-mutation", method: "mutation",
    result: "unknown", producer: { source: "ci" }, payload: { report_digest: "sha256:" + "b".repeat(64),
      mutation_counts: { generated: 1, "x-pending": 0 }, catching_tests: { value: 1, unit: "test case" } } };
  assert.equal(validate("evidence", base).ok, true);
  assert.equal(validate("evidence", { ...base, payload: { ...base.payload, report_digest: "bad" } }).ok, false);
  assert.equal(validate("evidence", { ...base, payload: { ...base.payload, mutation_counts: { generated: 20_001 } } }).ok, false);
  assert.equal(validate("evidence", { ...base, payload: { ...base.payload, catching_tests: { value: 1, unit: "mutant" } } }).ok, false);
  assert.equal(validate("evidence", { ...base, payload: { ...base.payload, catching_tests: undefined } }).ok, true);
  assert.equal(validate("evidence", { ...base, kind: "measurement", payload: {
    metric: "mutation", value: 1, threshold: 0, direction: "higher-is-better", samples: 1, baseline_value: 0, rule: "gte",
    scope: "all", confidence: 1, mutation_counts: { generated: 1 },
  } }).ok, false);
});

test("[AB-6] local mutation-only project has zero test totals and a malformed report is not a failed process", async (t) => {
  const input = await fixture(t);
  await cp(path.resolve("kit"), path.join(input.repo.path, "kit"), { recursive: true });
  await input.repo.write("tenet.yaml", "standard: 0.1.1\nkit_path: kit\nlevel: observe\nchecks:\n  mutate:\n    run: node mutation.mjs\n    report: mutation\n    dimension: functional\n");
  await input.repo.write("mutation.mjs", 'process.stdout.write("{broken");\n');
  await input.repo.write("tenet.yaml", "standard: 0.1.1\nkit_path: kit\nlevel: observe\nchecks:\n  mutate:\n    run: node mutation.mjs\n    report: mutation\n    report_from: stdout\n    dimension: functional\n");
  input.repo.git(["add", "."]);
  input.repo.git(["commit", "-qm", "policy"]);
  let stdout = "";
  const execute = () => run(["--json", "--offline", "verify", "--local"], { cwd: input.repo.path, now: () => new Date(at),
    stdout: { write: (value) => { stdout += String(value); } }, stderr: { write: () => {} } });
  assert.equal(await execute(), 0);
  const result = JSON.parse(stdout);
  assert.equal(result.result.card.tests.total, 0);
  assert.ok(result.errors.some((entry: { code: string }) => entry.code === "TN-REPORT-MALFORMED"));
  await input.repo.write("mutation.mjs", 'process.stdout.write("{broken"); process.exitCode = 1;\n');
  stdout = "";
  assert.equal(await execute(), 1);
});

test("[AB-7] ordinary checks keep explicit dimension and method in their bundle", async (t) => {
  const input = await fixture(t);
  const data = await runChecks(policy({ run: "nothing", report: "none", dimension: "functional", method: "unit" }) as never, {
    cwd: input.repo.path, repository: "fixture/checkout",
    tested: { commit: input.head, head: input.head, base: input.base, kind: "head" },
    run: { id: "42", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
    directory: `.tenet/test-bundle-${++bundle}`,
  }, { execute: async () => ({ exitCode: 0, stdout: Buffer.alloc(0), timedOut: false }) } as never);
  assert.equal((data.bundle.checks[0] as Record<string, unknown>)["x-dimension"], "functional");
  assert.equal((data.bundle.checks[0] as Record<string, unknown>)["x-method"], "unit");
});

test("[AB-8] a forged bundle summary never replaces the raw mutation report", async (t) => {
  const input = await fixture(t);
  const raw = bytes(mutation());
  await input.repo.write(".tenet/reports/mutate.json", raw);
  const result = await recorded(input, mutationCheck, raw, true);
  const entry = (result.card as never as { "x-mutation": Array<{ evidence: { payload: { mutation_counts: { generated: number }; catching_tests: { value: number } } } }> })["x-mutation"]?.[0];
  assert.equal(entry?.evidence.payload.mutation_counts.generated, 1);
  assert.equal(entry?.evidence.payload.catching_tests.value, 2);
});

test("[AB-9] a timed-out mutation check cannot empty passing test reports", async (t) => {
  const input = await fixture(t);
  const checks = { unit: { run: "test", report: "junit" }, mutate: mutationCheck };
  const result = await mixed(input, checks, checks, "timeout");
  assert.equal(result.card.tests.total, 1);
  assert.equal(result.card.tests.passed, 1);
  assert.equal(result.card.items[0]?.result, "passed");
  assert.ok(result.card.why.some(({ text }) => /mutation.*timed out/i.test(text)));
});

test("[AB-10] mutation does not label report none or a proposed passing test as missing", async (t) => {
  const input = await fixture(t);
  const none = await mixed(input, { unit: { run: "test", report: "none" }, mutate: mutationCheck });
  assert.equal(none.card.tests.report, "ok");
  assert.equal(none.wrote, true);
  const other = await fixture(t);
  const proposed = await mixed(other, { mutate: mutationCheck },
    { mutate: mutationCheck, unit: { run: "test", report: "junit" } });
  assert.equal(proposed.card.tests.report, "ok");
  assert.equal(proposed.card.tests.total, 1);
  assert.equal(proposed.card.tests.passed, 1);
  assert.equal(proposed.wrote, true);
});

test("[AB-11] oversized mutation files are advisory and never stop the process", async (t) => {
  const input = await fixture(t);
  const report = path.join(input.repo.path, ".tenet/reports/mutate.json");
  await input.repo.write(".tenet/reports/mutate.json", "");
  await truncate(report, 52_428_801);
  const data = await produced(input, mutationCheck);
  assert.equal(data.bundle.checks[0]?.outcome, "success");
  assert.equal((data.bundle.checks[0] as Record<string, unknown>)["x-mutation-diagnostic"], "TN-REPORT-MALFORMED");
  assert.equal(data.files.get("reports/mutate.json"), undefined);
  const stdout = await produced(input, { ...mutationCheck, report_from: "stdout" }, undefined, Buffer.alloc(52_428_801));
  assert.equal(stdout.bundle.checks[0]?.outcome, "success");
  assert.equal((stdout.bundle.checks[0] as Record<string, unknown>)["x-mutation-diagnostic"], "TN-REPORT-MALFORMED");
  assert.equal(stdout.files.get("reports/mutate.json"), undefined);
});

test("[AB-12] catching tests may exceed mutant count without rejecting a valid report", () => {
  const base = { subject: { kind: "change", digest: "sha256:" + "a".repeat(64) }, claims: [], kind: "x-mutation", method: "mutation",
    result: "unknown", producer: { source: "ci" }, payload: { report_digest: "sha256:" + "b".repeat(64),
      mutation_counts: { generated: 1 }, catching_tests: { value: 20_001, unit: "test case" } } };
  assert.equal(validate("evidence", base).ok, true);
  const raw = bytes(mutation("Killed", Array.from({ length: 20_001 }, (_, i) => `t${i}`)));
  const parsed = mutationReport(raw, "mutation");
  assert.ok("summary" in parsed);
  assert.equal(parsed.summary.catching_tests?.value, 20_001);
});
