import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { jcs, sha256 } from "../../../dist/core/hash.js";
import { evaluateHealth, healthScopeDigest } from "../../../dist/verify/health.js";
import { collectHealth, healthSupervisionSubject } from "../../../dist/verify/health-record.js";
import { loadPolicy } from "../../../dist/policy/index.js";
import { record } from "../../../dist/verify/record.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const digest = (value: unknown) => `sha256:${sha256(jcs(value))}`;
const raw = (value: Buffer) => `sha256:${sha256(value)}`;
const area = { paths: ["src/**"], owners: ["owner"], source: "tenet.yaml" as const };
const indicator = { area: "code", check: "health", mode: "enforce" as const, scope_globs: ["src/**"], exclude_globs: [],
  kind: "finding_set" as const, scope: "area" as const, rule_scope: "lint" as const, max_new: 0 };
const scope = healthScopeDigest(indicator, area);
const policy = { standard: "0.1.1", level: "verify" as const, rules: { "health-ratchet": "enforce" as const },
  owners: [{ id: "owner", name: "Owner", roles: ["owner"] }],
  checks: { health: { run: "checker", report: "tenet-health-json" as const, inputs: [], tool: { name: "tenet", version: "1", config_digest: digest("config") } } },
  health: { indicators: { quality: indicator } } };
const baseline = { schema_version: 1 as const, entries: { "code::quality": { area: "code", indicator: "quality", kind: "finding_set" as const,
  tool: "tenet", tool_version: "1", config_digest: digest("config"), scope_digest: scope, allowed_counts: {} } } };
const report = Buffer.from(JSON.stringify({ schema_version: 1, coverage: { complete: true, analyzed_paths: ["src/a.ts"] },
  scope_digest: scope, entries: [{ kind: "finding_set", area: "code", indicator: "quality", findings: [] }] }));
const binding = { repository: "owner/repo", run_id: "42", attempt: 1, check: "health", slot: "report",
  tested_commit: "tested", base_commit: "base", executable_sha256: digest("executable"), config_sha256: digest("config"),
  expected_scope: { digest: scope, files: [{ path: "src/a.ts", source_sha256: digest("source") }], modules: [] } };
const receipt = { schema_version: 1 as const, capability: "built-in-verifier" as const, repository: binding.repository,
  run_id: binding.run_id, attempt: binding.attempt, check: binding.check, slot: "report", tested_commit: binding.tested_commit,
  base_commit: binding.base_commit, executable_sha256: binding.executable_sha256, config_sha256: binding.config_sha256,
  report_sha256: raw(report), expected_scope_sha256: scope, files: binding.expected_scope.files, modules: [] };

function evaluate(receipts: unknown[] = [], optional = false) {
  return evaluateHealth({ policy: optional ? { ...policy, health: { indicators: { quality: { ...indicator, mode: "advise" } } } } : policy,
    areas: new Map([["code", area]]), changes: [{ status: "M", before: "src/a.ts", after: "src/a.ts", hunks: [{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 }] }],
    baseline, expectedPaths: () => ["src/a.ts"], reports: receipts.length ? receipts.map((runnerReceipt) => ({ check: "health",
      format: "tenet-health-json", exitCode: 0, bytes: report, supervision: binding, runnerReceipt })) :
      [{ check: "health", format: "tenet-health-json", exitCode: 0, bytes: report, supervision: binding }] })[0]!;
}

test("CP0064: admitted receipt grants coverage and is retained for signing", () => {
  const result = evaluate([receipt]);
  assert.equal(result.status, "holding");
  assert.equal(result.coverage_unverified, undefined);
  assert.equal(result.runner_receipt_digest, digest(receipt));
});

test("CP0064: missing, partial, stale and swapped receipts are unverified and optional stays advisory", () => {
  for (const value of [[], [null], [{ ...receipt, files: [] }], [{ ...receipt, attempt: 2 }], [{ ...receipt, check: "other" }]]) {
    const required = evaluate(value);
    assert.equal(required.status, "unknown");
    assert.equal(required.coverage_unverified, true);
    assert.equal(required.blocks, true);
    assert.equal(required.gateCredit, 0);
    const optional = evaluate(value, true);
    assert.equal(optional.status, "unknown");
    assert.equal(optional.coverage_unverified, true);
    assert.equal(optional.blocks, false);
  }
});

test("CP0064: conflicting duplicate receipts never grant coverage", () => {
  assert.equal(evaluate([receipt, structuredClone(receipt)]).status, "holding");
  const result = evaluate([receipt, { ...receipt, files: [] }]);
  assert.equal(result.status, "unknown");
  assert.equal(result.coverage_unverified, true);
  assert.equal(result.blocks, true);
});

test("CP0064-4: a made-up executable cannot pin itself", async (t) => {
  const repo = await tmpRepo("supervision-unpinned");
  t.after(repo.cleanup);
  const fullPolicy = { ...policy, areas: { code: { paths: ["src/**"], owners: ["owner"] } } };
  await repo.write("tenet.yaml", JSON.stringify(fullPolicy));
  await repo.write(".tenet/health-baseline.json", JSON.stringify(baseline));
  await repo.write("src/a.ts", "before\n"); repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("src/a.ts", "after\n"); repo.git(["add", "."]); repo.git(["commit", "-qm", "tested"]);
  const tested = repo.git(["rev-parse", "HEAD"]).trim();
  const source = await readFile(path.join(repo.path, "src/a.ts"));
  const value = { ...receipt, run_id: "42", tested_commit: tested, base_commit: base, executable_sha256: digest("made-up"),
    files: [{ path: "src/a.ts", source_sha256: raw(source) }] };
  const bundle = { schema_version: 1, "x-repository": "owner/repo", run: { id: "42", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
    tested: { kind: "head", commit: tested, head: tested, base }, checks: [{ name: "health", exit_code: 0, outcome: "success",
      duration_ms: 1, report: "health.json", report_sha256: sha256(report), inputs: [], runner_receipt: value }] };
  const loaded = await loadPolicy({ cwd: repo.path });
  const result = await collectHealth(bundle.tested, loaded, [{ bundle, files: new Map([["health.json", report]]) }], repo.path, []);
  assert.equal(result.results[0]?.coverage_unverified, true);
  assert.match(result.results[0]?.supervision_reason ?? "", /x-executable-sha256/);
});

test("CP0064-4: a made-up scope digest cannot replace the policy digest", async (t) => {
  const repo = await tmpRepo("supervision-scope");
  t.after(repo.cleanup);
  const fullPolicy = { ...policy, areas: { code: { paths: ["src/**"], owners: ["owner"] } },
    checks: { health: { ...policy.checks.health, "x-executable-sha256": digest("executable") } } };
  await repo.write("tenet.yaml", JSON.stringify(fullPolicy));
  await repo.write(".tenet/health-baseline.json", JSON.stringify(baseline));
  await repo.write("src/a.ts", "before\n"); repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("src/a.ts", "after\n"); repo.git(["add", "."]); repo.git(["commit", "-qm", "tested"]);
  const tested = repo.git(["rev-parse", "HEAD"]).trim();
  const source = await readFile(path.join(repo.path, "src/a.ts"));
  const value = { ...receipt, run_id: "42", tested_commit: tested, base_commit: base, expected_scope_sha256: digest("made-up"),
    files: [{ path: "src/a.ts", source_sha256: raw(source) }] };
  const bundle = { schema_version: 1, "x-repository": "owner/repo", run: { id: "42", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
    tested: { kind: "head", commit: tested, head: tested, base }, checks: [{ name: "health", exit_code: 0, outcome: "success",
      duration_ms: 1, report: "health.json", report_sha256: sha256(report), inputs: [], runner_receipt: value }] };
  const loaded = await loadPolicy({ cwd: repo.path });
  const result = await collectHealth(bundle.tested, loaded, [{ bundle, files: new Map([["health.json", report]]) }], repo.path, []);
  assert.equal(result.results[0]?.coverage_unverified, true);
  assert.match(result.results[0]?.supervision_reason ?? "", /expected_scope_sha256/);
});

test("CP0064-4: matching false report and receipt edges cannot pin themselves", () => {
  const graph = { modules: ["A", "B"], edges: [{ from_module: "A", to_module: "B" }] };
  const architecture = { ...indicator, rule_scope: "architecture" as const };
  const architectureScope = healthScopeDigest(architecture, area);
  const graphReport = Buffer.from(JSON.stringify({ schema_version: 1, coverage: { complete: true, analyzed_paths: ["src/a.ts"], analyzed_modules: ["A", "B"] },
    scope_digest: architectureScope, entries: [{ kind: "finding_set", area: "code", indicator: "quality", findings: [], architecture_graph: graph }] }));
  const edgeDigest = digest([["A", "B"]]);
  const graphBinding = { ...binding, expected_scope: { ...binding.expected_scope, digest: architectureScope,
    modules: [{ id: "A", units: ["edges", "parser"] }, { id: "B", units: ["edges", "parser"] }] } };
  const graphReceipt = { ...receipt, report_sha256: raw(graphReport), edge_digest: edgeDigest, modules: [
    { id: "A", files_parsed: 1, edge_count: 1, units: [{ id: "edges", completed: true }, { id: "parser", completed: true }] },
    { id: "B", files_parsed: 1, edge_count: 0, units: [{ id: "edges", completed: true }, { id: "parser", completed: true }] },
  ], expected_scope_sha256: architectureScope };
  const result = evaluateHealth({ policy: { ...policy, health: { indicators: { quality: architecture }, architecture: { modules: { A: { paths: ["src/**"], area: "code" }, B: { paths: ["src/**"], area: "code" } } } } },
    areas: new Map([["code", area]]), changes: [{ status: "M", before: "src/a.ts", after: "src/a.ts", hunks: [{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 }] }],
    baseline: { ...baseline, entries: { "code::quality": { ...baseline.entries["code::quality"], scope_digest: architectureScope } } },
    expectedPaths: () => ["src/a.ts"], reports: [{ check: "health", format: "tenet-health-json", exitCode: 0, bytes: graphReport,
      supervision: graphBinding, runnerReceipt: graphReceipt }] })[0]!;
  assert.equal(result.coverage_unverified, true);
  assert.match(result.supervision_reason ?? "", /x-expected-edge-digest/);
});

async function twoIndicators(t: import("node:test").TestContext, different: boolean, order: string[], protectedCheck = true) {
  const repo = await tmpRepo("supervision-scopes");
  t.after(repo.cleanup);
  const required = { ...indicator, scope_globs: ["src/a.ts"] };
  const advisory = { ...indicator, mode: "advise" as const, scope_globs: different ? ["src/b.ts"] : ["src/a.ts"] };
  const byName = { required, advisory };
  const indicators = Object.fromEntries(order.map((name) => [name, byName[name as keyof typeof byName]]));
  const requiredScope = healthScopeDigest(required, area);
  const advisoryScope = healthScopeDigest(advisory, area);
  const fullPolicy = { ...policy, areas: { code: { paths: ["src/**"], owners: ["owner"] } },
    checks: { health: { ...policy.checks.health, tool: { ...policy.checks.health.tool, name: protectedCheck ? "tenet" : "third-party" },
      ...(protectedCheck ? { "x-executable-sha256": digest("executable"), "x-health-scope-sha256": requiredScope } : {}) } },
    health: { indicators } };
  const floor = { schema_version: 1, entries: Object.fromEntries(Object.entries(indicators).map(([name, value]) => [
    `code::${name}`, { area: "code", indicator: name, kind: "finding_set", tool: protectedCheck ? "tenet" : "third-party", tool_version: "1",
      config_digest: digest("config"), scope_digest: healthScopeDigest(value, area), allowed_counts: {} },
  ])) };
  await repo.write("tenet.yaml", JSON.stringify(fullPolicy));
  await repo.write(".tenet/health-baseline.json", JSON.stringify(floor));
  await repo.write("src/a.ts", "before a\n"); await repo.write("src/b.ts", "before b\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("src/a.ts", "after a\n"); await repo.write("src/b.ts", "after b\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "tested"]);
  const tested = repo.git(["rev-parse", "HEAD"]).trim();
  const names = ["src/a.ts"];
  const observed = await Promise.all(names.map(async (name) => ({ path: name, source_sha256: raw(await readFile(path.join(repo.path, name))) })));
  const bytes = Buffer.from(JSON.stringify({ schema_version: 1, coverage: { complete: true, analyzed_paths: names },
    scope_digest: requiredScope, entries: Object.keys(indicators).map((name) => ({ kind: "finding_set", area: "code", indicator: name, findings: [] })) }));
  const value = { ...receipt, run_id: "42", tested_commit: tested, base_commit: base, report_sha256: raw(bytes),
    expected_scope_sha256: requiredScope, files: observed };
  const bundle = { schema_version: 1, "x-repository": "owner/repo", run: { id: "42", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
    tested: { kind: "head", commit: tested, head: tested, base }, checks: [{ name: "health", exit_code: 0, outcome: "success",
      duration_ms: 1, report: "health.json", report_sha256: sha256(bytes), inputs: [], ...(protectedCheck ? { runner_receipt: value } : {}) }] };
  const loaded = await loadPolicy({ cwd: repo.path });
  const result = await collectHealth(bundle.tested, loaded, [{ bundle, files: new Map([["health.json", bytes]]) }], repo.path, []);
  return { subject: healthSupervisionSubject(loaded, result.results), results: Object.fromEntries(result.results.map((item) => [item.indicator, {
    status: item.status, blocks: item.blocks, coverage_unverified: item.coverage_unverified ?? false,
    reason: item.supervision_reason ?? "", code: item.code ?? "",
  }])), requiredScope, advisoryScope };
}

test("CP0064-5: different scopes for one check are unverified in either key order", async (t) => {
  const first = await twoIndicators(t, true, ["required", "advisory"]);
  const second = await twoIndicators(t, true, ["advisory", "required"]);
  assert.notEqual(first.requiredScope, first.advisoryScope);
  assert.deepEqual(first.results, second.results);
  assert.equal(first.results.required?.status, "unknown");
  assert.equal(first.results.required?.blocks, true);
  assert.equal(first.results.advisory?.status, "unknown");
  assert.equal(first.results.advisory?.blocks, false);
  assert.deepEqual(first.subject, { runner_receipts: [], coverage_unverified: ["health"] });
  for (const result of Object.values(first.results)) {
    assert.equal(result.coverage_unverified, true);
    assert.equal(result.reason, "Check health has different scopes; give each scope its own check.");
  }
});

test("CP0064-5: equal scopes for one check stay holding in either key order", async (t) => {
  const first = await twoIndicators(t, false, ["required", "advisory"]);
  const second = await twoIndicators(t, false, ["advisory", "required"]);
  assert.equal(first.requiredScope, first.advisoryScope);
  assert.deepEqual(first.results, second.results);
  assert.equal(first.results.required?.status, "holding");
  assert.equal(first.results.advisory?.status, "holding");
  assert.equal(first.subject?.runner_receipts.length, 1);
  assert.equal(first.subject?.coverage_unverified, undefined);
});

test("CP0064-5: a scope conflict is unverified even without a report", () => {
  const indicators = { required: { ...indicator, scope_globs: ["src/a.ts"] },
    advisory: { ...indicator, mode: "advise" as const, scope_globs: ["src/b.ts"] } };
  const results = evaluateHealth({ policy: { ...policy, health: { indicators } }, areas: new Map([["code", area]]),
    changes: [{ status: "M", before: "src/a.ts", after: "src/a.ts", hunks: [] },
      { status: "M", before: "src/b.ts", after: "src/b.ts", hunks: [] }], reports: [], laneChecks: ["health"] });
  assert.deepEqual(results.map((result) => [result.indicator, result.status, result.blocks, result.coverage_unverified,
    result.supervision_reason]), [
    ["advisory", "unknown", false, true, "Check health has different scopes; give each scope its own check."],
    ["required", "unknown", true, true, "Check health has different scopes; give each scope its own check."],
  ]);
});

test("CP0064-6: ordinary checks retain their results in either key order", async (t) => {
  const first = await twoIndicators(t, true, ["required", "advisory"], false);
  const second = await twoIndicators(t, true, ["advisory", "required"], false);
  assert.equal(jcs(first.results), jcs(second.results));
  assert.deepEqual(first.results, {
    advisory: { status: "unknown", blocks: false, coverage_unverified: false, reason: "", code: "TN-HEALTH-CONFIG-CHANGED" },
    required: { status: "holding", blocks: false, coverage_unverified: false, reason: "", code: "" },
  });
});

test("CP0064: admitted receipt facts are included in the signed evaluation subject", async (t) => {
  const repo = await tmpRepo("supervision-signed");
  t.after(repo.cleanup);
  const fullPolicy = { ...policy, specs: { id_prefix: "R", documents: [] },
    areas: { code: { paths: ["src/**"], owners: ["owner"] } }, checks: { health: { ...policy.checks.health,
      "x-executable-sha256": digest("executable"), "x-health-scope-sha256": scope },
      unit: { run: "npm test", report: "junit" } } };
  await repo.write("tenet.yaml", JSON.stringify(fullPolicy));
  await repo.write(".tenet/health-baseline.json", JSON.stringify(baseline));
  await repo.write("src/a.ts", "before\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("src/a.ts", "after\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "tested"]);
  const tested = repo.git(["rev-parse", "HEAD"]).trim();
  const source = await readFile(path.join(repo.path, "src/a.ts"));
  const signedReceipt = { ...receipt, run_id: "42", tested_commit: tested, base_commit: base,
    files: [{ path: "src/a.ts", source_sha256: raw(source) }] };
  const junit = Buffer.from('<testsuite><testcase name="unit"></testcase></testsuite>');
  const run = { id: "42", attempt: 1, workflow: "Tenet tests", head: tested, repository: "owner/repo", startedAt: "2026-12-23T10:00:00Z" };
  const bundle = { schema_version: 1, "x-repository": "owner/repo", run: { id: run.id, attempt: 1, workflow: run.workflow, job: "test", index: 0 },
    tested: { kind: "head", commit: tested, head: tested, base }, pr: 1, checks: [
      { name: "health", exit_code: 0, outcome: "success", duration_ms: 1, report: "health.json", report_sha256: sha256(report), inputs: [], runner_receipt: signedReceipt },
      { name: "unit", exit_code: 0, outcome: "success", duration_ms: 1, report: "unit.xml", report_sha256: sha256(junit), inputs: [] },
    ] };
  const files = new Map([["bundle.json", Buffer.from(JSON.stringify(bundle))], ["health.json", report], ["unit.xml", junit]]);
  const memory = () => {
    const files: Record<string, string> = {};
    return { files, read: async () => ({ tip: null, files: { ...files } }), write: async (_snapshot: unknown, values: Record<string, string>) => {
      Object.assign(files, values); return true;
    } };
  };
  const evidence = memory(), records = memory();
  const pair = generateKeyPairSync("ed25519");
  await record({ kind: "workflow_run", repository: "owner/repo", run, base, pulls: [1] }, {
    check: async () => ({ findings: [], summary: { errors: 0, warnings: 0, advises: 0 } }), touched: async () => [], deltas: async () => [],
    verifyLock: async () => {}, specification: async () => ({ blessed: false, requirements: [], blessings_changed: [] }),
  }, { cwd: repo.path, now: () => new Date("2026-12-23T10:00:00Z"), version: "0.4.3", render: () => "",
    checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }), records, evidence,
    signingKey: { key_id: "fixture", private_key: pair.privateKey },
    forge: { getPullRequest: async () => ({ number: 1, head: tested, base, body: "", author: "owner" }),
      findPullRequests: async () => [], latestRun: async () => run, upsertCheckRun: async () => {},
      downloadBundles: async () => ({ total: 1, missing: 0, bundles: [{ bundle, files }] }) },
  });
  const signed = Object.values(evidence.files).map((value) => JSON.parse(value)).find((value) => value.receipt?.subject?.runner_receipts);
  assert.ok(signed);
  assert.deepEqual(signed.receipt.subject.runner_receipts, [{ check: "health", slot: "report", digest: digest(signedReceipt) }]);
});
