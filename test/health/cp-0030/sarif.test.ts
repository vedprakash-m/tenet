import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { sha256 } from "../../../dist/core/hash.js";
import { loadPolicy } from "../../../dist/policy/index.js";
import { readHealthReport } from "../../../dist/reports/health.js";
import { bundleExisting } from "../../../dist/verify/run-checks.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const scope = "sha256:" + "a".repeat(64);
const coverage = { complete: true, analyzed_paths: ["src/a.ts"] };
const finding = (rule: string, file: string, line = 1) => ({
  ruleId: rule, message: { text: "finding" },
  locations: [{ physicalLocation: { artifactLocation: { uri: file }, region: { startLine: line } } }],
});
const run = (results: unknown[], extra: Record<string, unknown> = {}) => ({
  properties: { coverage, scope_digest: scope }, results, ...extra,
});
const bytes = (runs: unknown[]) => Buffer.from(JSON.stringify({ version: "2.1.0", runs }));
const parse = (runs: unknown[]) => {
  const report = readHealthReport("sarif", bytes(runs));
  assert.equal(report.format, "sarif");
  if (report.format !== "sarif") throw new Error("not SARIF");
  return report;
};

test("CP0030: previously admitted SARIF shapes keep their exact finding identity", () => {
  const hash = (value: string) => "sha256:" + sha256(value);
  const shapes = [
    { message: { text: "plain" }, snippet: undefined, expected: hash("plain"), hint: "plain" },
    { message: { text: "plain" }, snippet: "source", expected: hash("source"), hint: "plain" },
    { message: { markdown: "markdown" }, snippet: undefined, expected: hash(""), hint: undefined },
    { message: { markdown: "markdown" }, snippet: "source", expected: hash("source"), hint: undefined },
    { message: { id: "known" }, snippet: undefined, expected: hash(""), hint: undefined },
    { message: { id: "known" }, snippet: "source", expected: hash("source"), hint: undefined },
    { message: { id: "missing" }, snippet: undefined, expected: hash(""), hint: undefined },
    { message: { id: "missing" }, snippet: "source", expected: hash("source"), hint: undefined },
  ];
  for (const { message, snippet, expected, hint } of shapes) {
    const result = finding("rule", "src/a.ts");
    const legacyMessage = "text" in message ? message.text : undefined;
    const legacy = { rule_id: "rule", file: "src/a.ts", line: 1, end_line: 1,
      snippet_hash: hash((snippet ?? legacyMessage ?? "").replaceAll("\r\n", "\n").replace(/[ \t]+/g, " ")),
      ...(legacyMessage ? { hint: legacyMessage } : {}) };
    const report = parse([run([{ ...result, message,
      locations: [{ physicalLocation: { artifactLocation: { uri: "src/a.ts" },
        region: { startLine: 1, ...(snippet === undefined ? {} : { snippet: { text: snippet } }) } } }],
    }], { tool: { driver: { name: "tool", rules: [{ id: "rule", messageStrings: { known: { text: "descriptor" } } }] } } })]);
    const identity = { rule_id: "rule", file: "src/a.ts", line: 1, end_line: 1, snippet_hash: expected };
    assert.deepEqual(report.findings, [{ ...identity, ...(hint ? { hint } : {}) }]);
    assert.deepEqual(report.findings, [legacy]);
  }
  assert.equal(parse([run([{ ...finding("rule", "src/a.ts"), properties: { snippet_hash: hash("explicit") } }])]).findings[0]?.snippet_hash, hash("explicit"));
});

test("CP0030: real SARIF rule indexes, message IDs and artifact bases normalize", () => {
  const report = parse([run([{
    ruleIndex: 0, message: { id: "warning", arguments: ["value"] },
    locations: [{ physicalLocation: { artifactLocation: { index: 0 }, region: { startLine: 3, endLine: 4 } } }],
  }], {
    tool: { driver: { name: "tool", rules: [{ id: "lint-rule", messageStrings: { warning: { text: "bad {0}" } } }] } },
    artifacts: [{ location: { uri: "a.ts", uriBaseId: "SRC" } }],
    originalUriBaseIds: { SRC: { uri: "src/", uriBaseId: "%SRCROOT%" }, "%SRCROOT%": { uri: "file:///workspace/" } },
  })]);
  assert.equal(report.findings.length, 1);
  assert.deepEqual(report.findings[0], { rule_id: "lint-rule", file: "src/a.ts", line: 3, end_line: 4,
    snippet_hash: "sha256:" + sha256("bad value"), hint: "bad value" });
});

test("CP0030: exact SARIF findings are deduplicated and canonically sorted across runs", () => {
  const a = finding("rule-a", "src/a.ts", 1);
  const b = finding("rule-b", "src/b.ts", 1);
  const report = parse([run([b, a]), run([a, b])]);
  assert.equal(report.rawItems, 4);
  assert.deepEqual(report.findings.map(({ file, rule_id }) => [file, rule_id]), [["src/a.ts", "rule-a"], ["src/b.ts", "rule-b"]]);
});

test("CP0030: unsafe and cyclic SARIF URI bases stay malformed", () => {
  for (const extra of [
    { originalUriBaseIds: { A: { uri: "src/", uriBaseId: "B" }, B: { uri: "../", uriBaseId: "A" } } },
    { originalUriBaseIds: { A: { uri: "file:///outside/" } } },
  ]) {
    assert.throws(() => parse([run([{
      ruleId: "rule", message: { text: "x" },
      locations: [{ physicalLocation: { artifactLocation: { uri: "a.ts", uriBaseId: "A" }, region: { startLine: 1 } } }],
    }], extra)]), (error: { code?: string }) => error.code === "TN-REPORT-MALFORMED");
  }
  assert.throws(() => parse([run([finding("rule", "../outside.ts")])]),
    (error: { code?: string }) => error.code === "TN-REPORT-MALFORMED");
  assert.throws(() => parse([run([finding("rule", "%2e%2e%2foutside.ts")])]),
    (error: { code?: string }) => error.code === "TN-REPORT-MALFORMED");
});

test("CP0030: run-checks still admits SARIF and reports its coverage", async (t) => {
  const repo = await tmpRepo("cp0030-run-checks");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", JSON.stringify({ standard: "0.1.1", level: "observe",
    checks: { health: { run: "checker", report: "sarif", inputs: [] } } }));
  await repo.write(".tenet/reports/health.sarif", bytes([run([])]));
  const policy = await loadPolicy({ cwd: repo.path });
  const tested = { kind: "head" as const, commit: "a".repeat(40), head: "a".repeat(40), base: "b".repeat(40) };
  const result = await bundleExisting(policy, { cwd: repo.path, tested, repository: "fixture/project",
    run: { id: "42", attempt: 1, workflow: "test", job: "health", index: 0 }, outcome: "success" },
  { check: async () => ({ findings: [], summary: { errors: 0, warnings: 0, advises: 0 } }),
    touched: async () => [], deltas: async () => [] });
  assert.equal(result.bundle.checks[0]?.outcome, "success");
  assert.equal(result.bundle.checks[0]?.complete, true);
  await repo.write(".tenet/reports/health.sarif", Buffer.from('{"version":"2.1.0","runs":[]}'));
  const invalid = await bundleExisting(policy, { cwd: repo.path, directory: "invalid", tested, repository: "fixture/project",
    run: { id: "42", attempt: 1, workflow: "test", job: "health", index: 0 }, outcome: "success" },
  { check: async () => ({ findings: [], summary: { errors: 0, warnings: 0, advises: 0 } }),
    touched: async () => [], deltas: async () => [] });
  assert.equal(invalid.bundle.checks[0]?.outcome, "report-malformed");
});
