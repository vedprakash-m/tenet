import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { mapDiff } from "../../../dist/core/diff-mapper.js";
import { jcs, sha256 } from "../../../dist/core/hash.js";
import { buildPairedHunks, evaluateHealth, healthScopeDigest, reportSlots } from "../../../dist/verify/health.js";
import { decodeBundle } from "../../../dist/verify/bundle.js";

// The Proving scenario (GPT R5 F2, MAI R5 F1): one committed allowance for fingerprint K and one tested report with
// K inside the edited hunk. Only the base observation differs: K inside the old hunk earns credit, K at an unchanged
// line elsewhere does not. Missing or wrong-revision base evidence never earns gate credit.
const file = "src/payments/a.ts";
const snippet = "sha256:" + "1".repeat(64);
const config = "sha256:" + "2".repeat(64);
const area = { paths: ["src/payments/**"], source: "tenet.yaml" as const, owners: ["payments"] };
const areas = new Map([["payments", area]]);
const indicator = {
  kind: "finding_set" as const, area: "payments", check: "check-payments", mode: "enforce" as const,
  scope_globs: ["src/payments/**"], exclude_globs: [], scope: "touched_lines" as const, rule_scope: "lint",
  max_new: 0, paired_hunks: true,
};
const policy = {
  standard: "0.1.1", level: "verify" as const, rules: { "health-ratchet": "enforce" as const },
  owners: [{ id: "payments", name: "Payments owner", roles: ["owner"], forge_accounts: ["pay-owner"] }],
  checks: { "check-payments": { run: "checker", report: "tenet-health-json", inputs: [],
    tool: { name: "checker", version: "1.0.0", config_digest: config } } },
  health: { indicators: { "payment-health": indicator } },
};
const scope = healthScopeDigest(indicator, area);
const finding = (line: number) => ({ rule_id: "no-stale", file, line, end_line: line, symbol: "pay", snippet_hash: snippet });
const key = "sha256:" + sha256(jcs({ rule_id: "no-stale", file, symbol: "pay", snippet_hash: snippet }));
const baseline = { schema_version: 1 as const, entries: { "payments::payment-health": {
  area: "payments", indicator: "payment-health", kind: "finding_set" as const, tool: "checker", tool_version: "1.0.0",
  config_digest: config, scope_digest: scope, allowed_counts: { [key]: 1 },
} } };
const report = (lines: number[]) => Buffer.from(JSON.stringify({
  schema_version: 1, coverage: { complete: true, analyzed_paths: [file] }, scope_digest: scope,
  entries: [{ kind: "finding_set", area: "payments", indicator: "payment-health", findings: lines.map(finding) }],
}));

let cwd = "";
let target = "";
let tested = "";
let changes: Awaited<ReturnType<typeof mapDiff>>["changes"] = [];
let diffBase = "";
before(async () => {
  const parent = realpathSync(tmpdir());
  cwd = mkdtempSync(path.join(parent, "tenet-paired-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const lines = Array.from({ length: 120 }, (_, index) => "line " + (index + 1));
  git("init", "-q");
  git("config", "user.email", "test@example.test");
  git("config", "user.name", "Test");
  git("config", "core.autocrlf", "false");
  execFileSync("git", ["checkout", "-q", "-b", "main"], { cwd });
  const write = (content: string[]) => {
    mkdirSync(path.join(cwd, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(cwd, file), content.join("\n") + "\n");
    git("add", ".");
  };
  write(lines);
  git("commit", "-qm", "base");
  target = git("rev-parse", "HEAD");
  write(lines.map((line, index) => index === 20 ? "line 21 edited" : line));
  git("commit", "-qm", "tested");
  tested = git("rev-parse", "HEAD");
  ({ changes, diffBase } = await mapDiff(target, tested, cwd));
});
after(() => {
  const resolved = realpathSync(cwd);
  if (path.basename(resolved).startsWith("tenet-paired-")) rmSync(resolved, { recursive: true, force: true });
});

function evidence(baseLines: number[] | null, override: Record<string, unknown> = {}) {
  const testedBytes = report([21]);
  const baseBytes = baseLines ? report(baseLines) : undefined;
  const base = baseLines ? JSON.parse(baseBytes?.toString("utf8") ?? "{}").entries[0].findings : [];
  const built = buildPairedHunks(changes, base, [finding(21)], indicator, area, areas, baseline.entries["payments::payment-health"].allowed_counts);
  const map = {
    base_commit: diffBase, tested_commit: tested, target_commit: target, check: "check-payments", scope_digest: scope,
    base_report_sha256: sha256(baseBytes ?? Buffer.alloc(0)), tested_report_sha256: sha256(testedBytes), hunks: built.hunks,
    ...override,
  };
  return { testedBytes, baseBytes, map };
}

function evaluate(baseLines: number[] | null, override: Record<string, unknown> = {}, extra: { withoutMap?: boolean } = {}) {
  const { testedBytes, baseBytes, map } = evidence(baseLines, override);
  const results = evaluateHealth({
    policy, areas, changes, baseline, subject: { target, diffBase, tested },
    reports: [{ check: "check-payments", format: "tenet-health-json", exitCode: 0, inputs: [], bytes: testedBytes,
      ...(baseBytes ? { baseBytes } : {}), ...(extra.withoutMap ? {} : { pairedHunks: map }) }],
  });
  const [result] = results;
  assert.ok(result);
  return result;
}

test("[R-175] the same allowance and tested report hold with K in the old hunk and regress with K elsewhere", () => {
  assert.deepEqual(changes[0]?.hunks.map(({ oldStart, oldCount, newStart, newCount }) => [oldStart, oldCount, newStart, newCount]),
    [[21, 1, 21, 1]]);
  const inside = evaluate([21]);
  assert.equal(inside.mode, "enforce");
  assert.equal(inside.status, "holding");
  assert.equal(inside.paired?.admission, "admitted");
  assert.equal(inside.gateCredit, 1);
  assert.equal(inside.blocks, false);
  assert.deepEqual(inside.paired?.paired, [{ hunk_id: 0, old_index: 0, new_index: 0 }]);
  const outside = evaluate([100]);
  assert.equal(outside.status, "regressed");
  assert.equal(outside.code, "TN-HEALTH-REGRESSED");
  assert.equal(outside.excessTotal, 1);
  assert.equal(outside.blocks, true);
  assert.equal(outside.gateCredit, 0);
  assert.deepEqual(outside.findingKeys, [key]);
});

test("[R-175] missing, wrong-base, stale, mismatched or incomplete base evidence never earns gate credit", () => {
  const cases: [string, ReturnType<typeof evaluate>, string, string | undefined][] = [
    ["absent base report and map", evaluate(null, {}, { withoutMap: true }), "TN-HEALTH-PROVENANCE", "missing-base-report"],
    ["absent base report", evaluate(null), "TN-HEALTH-PROVENANCE", "missing-base-report"],
    ["map names the target instead of the merge base", evaluate([21], { base_commit: "f".repeat(40) }),
      "TN-HEALTH-PROVENANCE", "wrong-base-report"],
    ["map built against another target", evaluate([21], { target_commit: "e".repeat(40) }), "TN-HEALTH-PROVENANCE", "wrong-base-report"],
    ["map built for another tested commit", evaluate([21], { tested_commit: "d".repeat(40) }),
      "TN-HEALTH-PROVENANCE", "tested-digest-unverifiable"],
    ["tested report digest mismatch", evaluate([21], { tested_report_sha256: "c".repeat(64) }),
      "TN-HEALTH-PROVENANCE", "tested-digest-mismatch"],
    ["base report digest differs", evaluate([21], { base_report_sha256: "b".repeat(64) }), "TN-HEALTH-PROVENANCE", "base-digest-mismatch"],
    ["map for another check", evaluate([21], { check: "other" }), "TN-HEALTH-PROVENANCE", "wrong-base-report"],
    ["map hunks differ from ALG-15", evaluate([21], { hunks: [] }), "TN-HEALTH-PROVENANCE", "wrong-hunk-scope"],
    ["mismatched scope", evaluate([21], { scope_digest: "sha256:" + "a".repeat(64) }), "TN-HEALTH-CONFIG-CHANGED", undefined],
  ];
  for (const [name, result, code, reason] of cases) {
    assert.equal(result.status, "unknown", name);
    assert.equal(result.code, code, name);
    assert.equal(result.gateCredit, 0, name);
    assert.equal(result.blocks, true, name);
    assert.equal(result.paired?.detail?.reason, reason, name);
    if (reason) {
      assert.equal(result.paired?.admission, "refused", name);
      assert.equal(result.paired?.detail?.expected_base, diffBase, name);
    }
  }
});

test("[R-175] incomplete base coverage earns no credit", () => {
  const { testedBytes, map } = evidence([21]);
  const baseBytes = Buffer.from(JSON.stringify({ ...JSON.parse(report([21]).toString("utf8")),
    coverage: { complete: false, analyzed_paths: [file] } }));
  const [result] = evaluateHealth({ policy, areas, changes, baseline, subject: { target, diffBase, tested },
    reports: [{ check: "check-payments", format: "tenet-health-json", exitCode: 0, inputs: [], bytes: testedBytes, baseBytes,
      pairedHunks: { ...map, base_report_sha256: sha256(baseBytes) } }] });
  assert.equal(result?.status, "unknown");
  assert.equal(result?.paired?.detail?.reason, "incomplete-base-report");
  assert.equal(result?.gateCredit, 0);
});

test("[R-175] paired credit refuses more than one report slot for the check", () => {
  const { testedBytes, baseBytes, map } = evidence([21]);
  const slot = { check: "check-payments", format: "tenet-health-json" as const, exitCode: 0, inputs: [], bytes: testedBytes,
    ...(baseBytes ? { baseBytes } : {}), pairedHunks: map };
  const [result] = evaluateHealth({ policy, areas, changes, baseline, subject: { target, diffBase, tested }, reports: [slot, slot] });
  assert.equal(result?.code, "TN-HEALTH-INCOMPATIBLE");
  assert.equal(result?.gateCredit, 0);
});

test("[R-175] without the target opt-in, touched_lines stays capped at advise", () => {
  const { paired_hunks: _opt, ...unpaired } = indicator;
  const { testedBytes } = evidence([21]);
  const [result] = evaluateHealth({ policy: { ...policy, health: { indicators: { "payment-health": unpaired } } }, areas, changes,
    baseline, subject: { target, diffBase, tested },
    reports: [{ check: "check-payments", format: "tenet-health-json", exitCode: 0, inputs: [], bytes: testedBytes }] });
  assert.equal(result?.mode, "advise");
  assert.equal(result?.gateCredit, 0);
  assert.equal(result?.paired, undefined);
});

test("[R-175] the bundle carries the base report and map, and a changed base report is refused", () => {
  const { testedBytes, baseBytes, map } = evidence([21]);
  assert.ok(baseBytes);
  const bundle = {
    schema_version: 1, "x-repository": "tenet/fixture",
    run: { id: "1", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
    tested: { commit: tested, kind: "head", head: tested, base: target }, pr: 1,
    checks: [{ name: "check-payments", exit_code: 0, outcome: "success", duration_ms: 1, inputs: [],
      report: "reports/tested.json", report_sha256: sha256(testedBytes),
      base_report: "reports/base.json", base_report_sha256: sha256(baseBytes), paired_hunks: map }],
  };
  const files = new Map([["bundle.json", Buffer.from(JSON.stringify(bundle))], ["reports/tested.json", testedBytes],
    ["reports/base.json", baseBytes]]);
  const data = decodeBundle(files);
  const [slot] = reportSlots([data], policy);
  assert.deepEqual(slot?.pairedHunks, map);
  assert.ok(slot?.baseBytes && Buffer.from(slot.baseBytes).equals(baseBytes));
  const [result] = evaluateHealth({ policy, areas, changes, baseline, subject: { target, diffBase, tested }, reports: reportSlots([data], policy) });
  assert.equal(result?.status, "holding");
  files.set("reports/base.json", report([100]));
  assert.throws(() => decodeBundle(files), /base report digest differs/);
});
