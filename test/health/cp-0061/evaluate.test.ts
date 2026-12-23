import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateHealth, healthScopeDigest, reportSlots, requiredHealthChecks } from "../../../dist/verify/health.js";

// The matrix path through the CP-0039 evaluator: shard reports are admitted and reduced before the existing scalar,
// finding-set and architecture comparisons run, and every refusal leaves the indicator unknown with no gate credit.
const config = "sha256:" + "2".repeat(64);
const area = { paths: ["src/pay/**"], source: "tenet.yaml" as const, owners: ["payments"] };
const areas = new Map([["payments", area]]);
const indicator = {
  kind: "scalar" as const, area: "payments", check: "check-pay", mode: "enforce" as const, scope_globs: ["src/pay/**"],
  exclude_globs: [], population: "area" as const, unit: "ratio", direction: "up" as const, tolerance: { kind: "absolute" as const, value: 0 },
};
const matrix = { mode: "matrix-distinct" as const, shards: [
  { id: "a", job: "health-a", scope_globs: ["src/pay/a/**"] },
  { id: "b", job: "health-b", scope_globs: ["src/pay/b/**"] },
] };
const tool = { name: "checker", version: "1.0.0", config_digest: config };
const policyWith = (check: Record<string, unknown>) => ({
  standard: "0.1.1", level: "verify" as const, rules: { "health-ratchet": "enforce" as const },
  owners: [{ id: "payments", name: "Payments owner", roles: ["owner"], forge_accounts: ["pay-owner"] }],
  checks: { "check-pay": { run: "checker", report: "tenet-health-json", inputs: [], tool, ...check } },
  health: { indicators: { "pay-ratio": indicator } },
});
const policy = policyWith({ matrix });
const scope = healthScopeDigest(indicator, area);
const baseline = { schema_version: 1 as const, entries: { "payments::pay-ratio": {
  area: "payments", indicator: "pay-ratio", kind: "scalar" as const, tool: "checker", tool_version: "1.0.0",
  config_digest: config, scope_digest: scope, numerator: 6, denominator: 10,
} } };
const changes = [{ status: "M", before: "src/pay/a/x.ts", after: "src/pay/a/x.ts", hunks: [{ newStart: 1, newCount: 30 }] }];
const report = (file: string, numerator: number, denominator: number) => Buffer.from(JSON.stringify({
  schema_version: 1, coverage: { complete: true, analyzed_paths: [file] }, scope_digest: scope,
  entries: [{ kind: "scalar", area: "payments", indicator: "pay-ratio", population: "area", unit: "ratio", direction: "up",
    numerator, denominator }],
}));
const shard = (shardId: string | undefined, bytes: Buffer, extra: Record<string, unknown> = {}) => ({
  check: "check-pay", format: "tenet-health-json" as const, exitCode: 0, inputs: [], bytes,
  ...(shardId ? { shardId } : {}), ...extra,
});
const a = shard("a", report("src/pay/a/x.ts", 7, 10));
const b = shard("b", report("src/pay/b/y.ts", 11, 20));

function evaluate(reports: ReturnType<typeof shard>[], used = policy) {
  const [result] = evaluateHealth({ policy: used, areas, changes, baseline, reports });
  assert.ok(result);
  return result;
}

test("[R-175] matrix-distinct shards sum numerators and denominators before the scalar comparison", () => {
  const holding = evaluate([a, b]);
  assert.equal(holding.status, "holding");
  assert.equal(holding.gateCredit, 1);
  assert.deepEqual(holding.coverage?.analyzed_paths, ["src/pay/a/x.ts", "src/pay/b/y.ts"]);
  assert.deepEqual(evaluate([b, a]), holding);
  const regressed = evaluate([a, shard("b", report("src/pay/b/y.ts", 5, 20))]);
  assert.equal(regressed.status, "regressed");
  assert.equal(regressed.code, "TN-HEALTH-REGRESSED");
});

test("[R-175] refused shard sets leave the indicator unknown, blocking and without credit", () => {
  const cases: [string, ReturnType<typeof evaluate>, string][] = [
    ["missing shard", evaluate([a]), "TN-REPORT-MISSING"],
    ["unknown shard", evaluate([a, b, shard("rogue", report("src/pay/a/x.ts", 1, 1))]), "TN-HEALTH-INCOMPATIBLE"],
    ["swapped scope", evaluate([shard("a", report("src/pay/b/y.ts", 7, 10)), b]), "TN-HEALTH-PROVENANCE"],
    ["claimed selector differs", evaluate([{ ...a, selector: ["src/pay/b/**"] }, b]), "TN-HEALTH-PROVENANCE"],
    ["conflicting rerun", evaluate([a, b, shard("a", report("src/pay/a/x.ts", 8, 10))]), "TN-HEALTH-INCOMPATIBLE"],
    ["shard without a manifest", evaluate([a], policyWith({})), "TN-POLICY-SCHEMA"],
    ["failed shard", evaluate([a, { ...b, exitCode: 1 }]), "TN-GATE-UNKNOWN"],
    ["shard for another config", evaluate([a, { ...b, configDigest: "sha256:" + "9".repeat(64) }]), "TN-HEALTH-CONFIG-CHANGED"],
  ];
  for (const [name, result, code] of cases) {
    assert.equal(result.status, "unknown", name);
    assert.equal(result.code, code, name);
    assert.equal(result.gateCredit, 0, name);
    assert.equal(result.blocks, true, name);
  }
});

test("[R-175] a check without a matrix keeps the CP-0039 single-report rule", () => {
  const single = policyWith({});
  const result = evaluate([shard(undefined, report("src/pay/a/x.ts", 6, 10))], single);
  assert.equal(result.status, "holding");
  const conflicting = evaluate([shard(undefined, report("src/pay/a/x.ts", 6, 10)), shard(undefined, report("src/pay/a/x.ts", 7, 10))], single);
  assert.equal(conflicting.code, "TN-HEALTH-INCOMPATIBLE");
});

test("[R-175] an indicator consumes its pinned secondary slot", () => {
  const slotted = policyWith({ matrix: { mode: "matrix-agree", shards: [{ id: "linux", job: "l" }, { id: "windows", job: "w" }] },
    health_reports: [{ id: "ratios", format: "tenet-health-json", indicators: ["pay-ratio"] }] });
  const bytes = report("src/pay/a/x.ts", 6, 10);
  const slot = (id: string) => shard(id, bytes, { slot: "ratios" });
  assert.equal(evaluate([slot("linux"), slot("windows")], slotted).status, "holding");
  // A report in the primary slot does not satisfy an indicator pinned to a secondary slot.
  assert.equal(evaluate([shard("linux", bytes), shard("windows", bytes)], slotted).code, "TN-REPORT-MISSING");
  assert.equal(evaluate([slot("linux")], slotted).code, "TN-REPORT-MISSING");
});

test("[R-175] check requiredness follows the indicator's pinned slot format", () => {
  const nativeSlot = policyWith({
    report: "lcov",
    health_reports: [{ id: "ratios", format: "tenet-health-json", indicators: ["pay-ratio"] }],
  });
  const rawSlot = policyWith({
    health_reports: [{ id: "ratios", format: "lcov", indicators: ["pay-ratio"] }],
  });
  assert.deepEqual([...requiredHealthChecks(nativeSlot, areas, changes, [])], ["check-pay"]);
  assert.deepEqual([...requiredHealthChecks(rawSlot, areas, changes, [])], []);
});

test("[R-176] the matrix path uses the Q5 cycle witness while evaluating composed architecture graphs", () => {
  const architectureIndicator = {
    kind: "finding_set" as const, area: "payments", check: "check-pay", mode: "enforce" as const,
    scope_globs: ["src/pay/**"], exclude_globs: [], scope: "area" as const,
    rule_scope: "architecture" as const, max_new: 0,
  };
  const architectureMatrix = { mode: "matrix-distinct" as const, shards: [
    { id: "a", job: "health-a", scope_globs: ["A", "C"] },
    { id: "b", job: "health-b", scope_globs: ["B", "D"] },
  ] };
  const architecturePolicy = {
    ...policyWith({ matrix: architectureMatrix }),
    health: {
      architecture: { modules: {
        A: { paths: ["src/pay/a/**"], area: "payments" }, B: { paths: ["src/pay/b/**"], area: "payments" },
        C: { paths: ["src/pay/c/**"], area: "payments" }, D: { paths: ["src/pay/d/**"], area: "payments" },
      } },
      indicators: { "pay-cycles": architectureIndicator },
    },
  };
  const architectureScope = healthScopeDigest(architectureIndicator, area);
  const architectureBaseline = { schema_version: 1 as const, entries: { "payments::pay-cycles": {
    area: "payments", indicator: "pay-cycles", kind: "finding_set" as const, tool: "checker", tool_version: "1.0.0",
    config_digest: config, scope_digest: architectureScope, allowed_counts: {},
  } } };
  const architectureReport = (modules: string[], edges: { from_module: string; to_module: string }[]) =>
    Buffer.from(JSON.stringify({
      schema_version: 1, coverage: { complete: true, analyzed_modules: modules }, scope_digest: architectureScope,
      entries: [{ kind: "finding_set", area: "payments", indicator: "pay-cycles", findings: [],
        architecture_graph: { modules, edges } }],
    }));
  const reports = [
    shard("a", architectureReport(["A", "C"], [
      { from_module: "A", to_module: "B" }, { from_module: "B", to_module: "C" },
      { from_module: "C", to_module: "A" },
    ])),
    shard("b", architectureReport(["B", "D"], [
      { from_module: "B", to_module: "D" }, { from_module: "D", to_module: "B" },
    ])),
  ];
  const [result] = evaluateHealth({
    policy: architecturePolicy, areas, changes, baseline: architectureBaseline, reports,
  });
  assert.ok(result?.cyclicEdges, JSON.stringify(result));
  assert.equal(result?.cyclicEdges?.[0]?.hint, "B → D → B");
});

test("[R-175] bundle entries carry their shard, slot and claimed selector into report slots", () => {
  const files = new Map([["a.json", Buffer.from("{}")], ["b.json", Buffer.from("[]")]]);
  const slots = reportSlots([{ bundle: { checks: [
    { name: "check-pay", exit_code: 0, inputs: [], report: "a.json", shard_id: "a", scope_globs: ["src/pay/a/**"] },
    { name: "check-pay", exit_code: 0, inputs: [], report: "b.json", shard_id: "b", slot: "ratios" },
  ] }, files }], policyWith({ health_reports: [{ id: "ratios", format: "sarif", indicators: ["pay-ratio"] }] }));
  assert.deepEqual(slots.map(({ shardId, slot, selector, format }) => ({ shardId, slot, selector, format })), [
    { shardId: "a", slot: undefined, selector: ["src/pay/a/**"], format: "tenet-health-json" },
    { shardId: "b", slot: "ratios", selector: undefined, format: "sarif" },
  ]);
});
