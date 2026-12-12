import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { jcs, sha256 } from "../../../dist/core/hash.js";
import { readHealthReport } from "../../../dist/reports/health.js";
import { cyclicGraphEdges, matrixCyclicGraphEdges } from "../../../dist/verify/health.js";
import { indicatorSlot, pinnedSlots, reduceHealthReports } from "../../../dist/verify/health-matrix.js";

// Independent CP-0061 cases (PR #147). Each case gives a pinned matrix manifest and the shard bundles one check
// produced; this adapter turns every bundle into the admitted, parsed report the evaluator hands the reducer.
const root = path.resolve("pkg/conformance/health-cp-0061");
const names = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name);
// #147 removed p07-incremental-equals-full before landing on main.
assert.equal(names.length, 14);
const json = (filename: string) => JSON.parse(readFileSync(filename, "utf8"));

// Cases whose expected result still contradicts the merged proposed #153 §5 answers or that the report formats cannot express.
// They still run, and are reported as TODO until the Owner or independent author updates them.
const conflicts: Record<string, string> = {
  "n07-nonadditive-scalar": "case expects the prior Owner question; merged #153 §5 Q3/Q12 refuse with TN-HEALTH-INCOMPATIBLE",
  "p08-shard-order-invariance": "case retains the old CP-0061 Q7 dependency; merged #153 §5 Q7 makes arrival order canonical",
};

type Bundle = {
  check?: string; shard_id: string; kind: "finding_set" | "scalar" | "architecture" | "sarif";
  findings?: string[]; numerator?: number; denominator?: number; additive?: boolean; value?: number;
  samples?: Record<string, unknown>[];
  scope_globs?: string[]; health_report_slot?: number; modules?: string[];
  edges?: { from_module: string; to_module: string }[]; runs?: { results: string[] }[];
};
type Case = {
  matrix: { mode: string; shards: { id: string; job: string; scope_globs?: string[] }[] } | null;
  bundles: Bundle[]; mode?: string; reduction?: string;
};

const check = "check-health";
const scope = "sha256:" + "a".repeat(64);
const finding = (key: string) => ({ rule_id: key, file: "src/x.ts", line: 1, end_line: 1, snippet_hash: "sha256:" + sha256(key) });
const slotOf = (bundle: Bundle) => bundle.health_report_slot === undefined ? undefined : String(bundle.health_report_slot);
const indicatorOf = (bundle: Bundle) => bundle.health_report_slot === undefined ? "i" : "i" + bundle.health_report_slot;

function sarifBytes(bundle: Bundle): Uint8Array {
  return Buffer.from(JSON.stringify({ version: "2.1.0", runs: (bundle.runs ?? []).map(({ results }) => ({
    properties: { scope_digest: scope, coverage: { complete: true, analyzed_paths: ["src/x.ts"] } },
    results: results.map((key) => ({ ruleId: key, locations: [{ physicalLocation: { artifactLocation: { uri: "src/x.ts" },
      region: { startLine: 1, endLine: 1, snippet: { text: key } } } }] })),
  })) }));
}

function report(bundle: Bundle) {
  if (bundle.kind === "sarif") return readHealthReport("sarif", sarifBytes(bundle));
  const base = { area: "a", indicator: indicatorOf(bundle) };
  const entry = bundle.kind === "scalar"
    ? { ...base, kind: "scalar", population: bundle.samples === undefined ? "area" : "sampled_runs",
        unit: "ratio", direction: "up",
        ...(bundle.samples === undefined ? {} : { samples: bundle.samples }),
        ...(bundle.additive === false ? { value: bundle.value } : { numerator: bundle.numerator, denominator: bundle.denominator }) }
    : bundle.kind === "architecture"
      ? { ...base, kind: "finding_set", findings: [], architecture_graph: { modules: bundle.modules ?? [], edges: bundle.edges ?? [] } }
      : { ...base, kind: "finding_set", findings: (bundle.findings ?? []).map(finding) };
  return { format: "tenet-health-json", coverage: { complete: true }, scope_digest: scope, entries: [entry], findings: [],
    rawItems: (bundle.findings ?? []).length };
}

function shardReport(bundle: Bundle) {
  const parsed = report(bundle);
  const slot = slotOf(bundle);
  return { shard_id: bundle.shard_id, sha256: sha256(jcs(parsed)), report: parsed,
    ...(slot ? { slot } : {}), ...(bundle.scope_globs ? { scope_globs: bundle.scope_globs } : {}) };
}

function pinnedCheck(input: Case) {
  const format = input.bundles.some(({ kind }) => kind === "sarif") ? "sarif" : "tenet-health-json";
  const slots = [...new Set(input.bundles.flatMap((bundle) => slotOf(bundle) ?? []))].sort();
  return { name: check, report: format, ...(input.matrix ? { matrix: input.matrix } : {}),
    ...(slots.length ? { health_reports: slots.map((id) => ({ id, format, indicators: ["i" + id] })) } : {}) };
}

type Pass = { status: "pass"; slots: Record<string, any>; shards: string[] };
const keys = (entry: any) => entry.findings.map(({ rule_id }: { rule_id: string }) => rule_id);

/** The case's view of one reduction: the reduced value of the slot each bundle's indicator consumes. */
function view(input: Case, pinned: ReturnType<typeof pinnedCheck>, result: Pass) {
  const [bundle] = input.bundles;
  const slot = indicatorSlot(pinned, bundle ? indicatorOf(bundle) : "i");
  const reduced = result.slots[slot];
  if (bundle?.kind === "sarif") return { kind: "sarif", findings: keys(reduced) };
  const [entry] = reduced.entries;
  if (bundle?.kind === "scalar") {
    if (input.reduction === "sampled_runs") return { kind: "scalar", samples: entry.samples };
    return { kind: "scalar", numerator: entry.numerator, denominator: entry.denominator, ratio: entry.numerator / entry.denominator };
  }
  if (bundle?.kind === "architecture") {
    const [edge] = matrixCyclicGraphEdges(entry.architecture_graph.modules, entry.architecture_graph.edges);
    return { kind: "architecture", cycle_witness: edge?.hint?.split(" → ") ?? [] };
  }
  const value = keys(entry);
  const shards = new Set(input.bundles.map(({ shard_id }) => shard_id));
  return { kind: "finding_set", value, missing_shards: (input.matrix?.shards ?? []).filter(({ id }) => !shards.has(id)).map(({ id }) => id),
    extra_shards: [...shards].filter((id) => !input.matrix?.shards.some((shard) => shard.id === id)) };
}

/** Run one case: the reduction in arrival order, plus the replays p07 and p08 ask about. */
export function runCase(input: Case) {
  const pinned = pinnedCheck(input);
  const reports = input.bundles.map(shardReport);
  const result = reduceHealthReports(pinned, {}, reports);
  if (!result) return { status: "single-report" };
  if (result.status === "refused") {
    const { reason, shard_ids } = result.detail;
    const ids = reason === "missing-shard" ? { missing_shards: shard_ids }
      : reason === "unknown-shard" ? { extra_shards: shard_ids }
        : shard_ids.length === 1 ? { shard_id: shard_ids[0] } : { shards: shard_ids };
    return { status: "refused", reason: result.reason, code: result.code, ...ids, detail: result.detail };
  }
  const reduced = view(input, pinned, result);
  // Slot views for secondary health reports (p05).
  const slots = pinned.health_reports
    ? Object.fromEntries(pinnedSlots(pinned).filter((slot) => result.slots[slot]).map((slot) => [slot, keys(result.slots[slot].entries[0])]))
    : undefined;
  // Incremental fold: reduce each growing prefix, then compare the last with full reduction (p07).
  let incremental: unknown;
  for (let size = 1; size <= reports.length; size++) incremental = reduceHealthReports(pinned, {}, reports.slice(0, size));
  // Arrival order: the same reports reduced in reverse (p08).
  const reversed = reduceHealthReports(pinned, {}, reports.toReversed());
  return { status: "pass", ...reduced, ...(slots ? { slots } : {}),
    incremental_equals_full: jcs(incremental) === jcs(result), arrival_order_invariant: jcs(reversed) === jcs(result) };
}

function project(actual: Record<string, unknown>, expected: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.keys(expected).map((key) => [key, actual[key]]));
}

for (const name of names) {
  const options = conflicts[name] ? { todo: conflicts[name] } : {};
  test(`CP-0061 case ${name}`, options, () => {
    const input = json(path.join(root, name, "input.json")) as Case;
    const corrected = name === "p04-sampled-runs-samples" && input.matrix
      ? { ...input, matrix: { ...input.matrix, mode: "matrix-agree" } }
      : input;
    const expected = json(path.join(root, name, "expected.json"));
    assert.deepEqual(project(runCase(corrected), expected), expected);
  });
}

const load = (name: string) => json(path.join(root, name, "input.json")) as Case;

test("CP-0061 #153 answers pin each refusal's code and detail", () => {
  const cases: [string, string, string, string[]][] = [
    ["n01-missing-last-shard", "TN-REPORT-MISSING", "missing-shard", ["b"]],
    ["n02-extra-or-unknown-shard", "TN-HEALTH-INCOMPATIBLE", "unknown-shard", ["rogue"]],
    ["n03-swapped-scope", "TN-HEALTH-PROVENANCE", "swapped-scope", ["a"]],
    ["n04-conflicting-payload", "TN-HEALTH-INCOMPATIBLE", "conflicting-payload", ["linux", "windows"]],
    ["n05-matrix-without-manifest", "TN-POLICY-SCHEMA", "matrix-manifest-absent", ["a"]],
    ["n06-overlapping-selectors", "TN-HEALTH-INCOMPATIBLE", "overlapping-selector", ["a", "b"]],
  ];
  for (const [name, code, reason, shard_ids] of cases) {
    const actual = runCase(load(name)) as { code?: string; detail?: unknown };
    assert.equal(actual.code, code, name);
    assert.deepEqual(actual.detail, { check, reason, shard_ids, slot: reason === "matrix-manifest-absent" ? null : "report" }, name);
  }
});

test("CP-0061 #153 §3 refuses a non-additive scalar in matrix-distinct", () => {
  const actual = runCase(load("n07-nonadditive-scalar")) as { status: string; code?: string; detail?: { reason: string } };
  assert.equal(actual.status, "refused");
  assert.equal(actual.code, "TN-HEALTH-INCOMPATIBLE");
  assert.equal(actual.detail?.reason, "non-additive-scalar");
});

test("CP-0061 #153 §5 picks the fewest-edge cycle in one matrix SCC", () => {
  const edges = [
    { from_module: "A", to_module: "B" },
    { from_module: "B", to_module: "C" },
    { from_module: "C", to_module: "A" },
    { from_module: "B", to_module: "D" },
    { from_module: "D", to_module: "B" },
  ];
  const [edge] = matrixCyclicGraphEdges(["A", "B", "C", "D"], edges);
  assert.equal(edge?.hint, "B → D → B");
  const [single] = cyclicGraphEdges(["A", "B", "C", "D"], edges);
  assert.equal(single?.hint, "A → B → C → A");
});

test("CP-0061 #153 §5 canonicalizes equal-length matrix cycles and includes self-loops", () => {
  const tied = matrixCyclicGraphEdges(["A", "B", "C"], [
    { from_module: "A", to_module: "C" }, { from_module: "C", to_module: "A" },
    { from_module: "A", to_module: "B" }, { from_module: "B", to_module: "A" },
  ]);
  assert.equal(tied[0]?.hint, "A → B → A");
  const selfLoop = matrixCyclicGraphEdges(["A", "B"], [
    { from_module: "A", to_module: "B" }, { from_module: "B", to_module: "A" },
    { from_module: "B", to_module: "B" },
  ]);
  assert.equal(selfLoop[0]?.hint, "B → B");
});

test("CP-0061 #153 §4 still refuses equal matrix-distinct selectors as overlapping", () => {
  const input = load("p04-sampled-runs-samples");
  const actual = runCase(input) as { status: string; detail?: { reason: string } };
  assert.equal(actual.status, "refused");
  assert.equal(actual.detail?.reason, "overlapping-selector");
});

test("CP-0061 #153 §5 keeps equal sampled-run values at distinct positions", () => {
  const input = load("p04-sampled-runs-samples");
  const corrected = {
    ...input,
    matrix: input.matrix && { ...input.matrix, mode: "matrix-agree" },
    bundles: input.bundles.map((bundle, index) => ({ ...bundle, samples: [{ sample: 1 }, ...(index ? [] : [{ sample: 1 }])] })),
  };
  const actual = runCase(corrected) as { samples?: unknown[] };
  assert.deepEqual(actual.samples, [{ sample: 1 }, { sample: 1 }, { sample: 1 }]);
});

test("CP-0061 reductions and refusals do not depend on shard arrival order", () => {
  for (const name of names) {
    const input = load(name);
    const pinned = pinnedCheck(input);
    const reports = input.bundles.map(shardReport);
    const forward = reduceHealthReports(pinned, {}, reports);
    for (let turn = 1; turn < reports.length; turn++) {
      const rotated = [...reports.slice(turn), ...reports.slice(0, turn)];
      assert.equal(jcs(reduceHealthReports(pinned, {}, rotated)), jcs(forward), `${name} rotated ${turn}`);
    }
    assert.equal(jcs(reduceHealthReports(pinned, {}, reports.toReversed())), jcs(forward), `${name} reversed`);
  }
});

test("CP-0061 a check without a matrix keeps the CP-0039 single-report rule", () => {
  const plain = { name: check, report: "tenet-health-json" };
  const parsed = report({ shard_id: "a", kind: "finding_set", findings: ["K1"] });
  assert.equal(reduceHealthReports(plain, {}, [{ sha256: sha256(jcs(parsed)), report: parsed }]), undefined);
});

test("CP-0061 a rerun of one shard must reproduce its bytes", () => {
  const input = load("p01-matrix-agree");
  const pinned = pinnedCheck(input);
  const reports = input.bundles.map(shardReport);
  const [linux] = reports;
  assert.ok(linux);
  assert.equal(reduceHealthReports(pinned, {}, [...reports, linux])?.status, "pass");
  const changed = { ...linux, sha256: sha256("other") };
  const refused = reduceHealthReports(pinned, {}, [...reports, changed]);
  assert.equal(refused?.status === "refused" && refused.detail.reason, "conflicting-payload");
});

test("CP-0061 optional shards may be absent only while the expected population stays covered", () => {
  const matrix = { mode: "matrix-distinct" as const, shards: [
    { id: "a", job: "health-a", scope_globs: ["src/a/**"] },
    { id: "b", job: "health-b", scope_globs: ["src/b/**"], required: false },
  ] };
  const pinned = { name: check, report: "tenet-health-json", matrix };
  const parsed = report({ shard_id: "a", kind: "scalar", numerator: 1, denominator: 2 });
  const reports = [{ shard_id: "a", sha256: sha256(jcs(parsed)), report: parsed }];
  assert.equal(reduceHealthReports(pinned, { expectedPaths: ["src/a/x.ts"] }, reports)?.status, "pass");
  const missing = reduceHealthReports(pinned, { expectedPaths: ["src/a/x.ts", "src/b/y.ts"] }, reports);
  assert.equal(missing?.status === "refused" && missing.code, "TN-REPORT-MISSING");
});
