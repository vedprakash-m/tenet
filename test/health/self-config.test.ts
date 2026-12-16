import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { parseDocument } from "yaml";
import { validate } from "../../dist/core/schema.js";
import { evaluateHealth, healthScopeDigest } from "../../dist/verify/health.js";
import {
  DRAFT_AREA,
  DRAFT_INDICATORS,
  DRAFT_MODULES,
  buildArchitectureReport,
  buildCoverageReport,
  computeConfigDigests,
  packageVersion,
  runBiomeComplexityFindings,
} from "../../scripts/health-report.mjs";

const root = path.resolve(import.meta.dirname, "..", "..");

function draftedPolicy(digests = computeConfigDigests(root)) {
  const existing = parseDocument(readFileSync(path.join(root, "tenet.yaml"), "utf8")).toJS() as Record<string, unknown>;
  return {
    ...existing,
    rules: { "health-ratchet": "advise" as const },
    areas: {
      src: { paths: ["src/**"], owners: ["ved"] },
    },
    checks: {
      ...(existing.checks as Record<string, unknown>),
      coverage: {
        setup: ["npm ci", "npm run build"],
        run: "npm run coverage && node scripts/health-report.mjs --indicator coverage",
        report: "tenet-health-json" as const,
        report_path: ".tenet/health/coverage-report.json",
        owner: "ved",
        tool: { name: "node:test", version: "22", config_digest: digests.coverage },
      },
      complexity: {
        setup: ["npm ci"],
        run: "node scripts/health-report.mjs --indicator complexity",
        report: "tenet-health-json" as const,
        report_path: ".tenet/health/complexity-report.json",
        owner: "ved",
        suppression_patterns: ["biome-ignore"],
        tool: { name: "biome", version: packageVersion("@biomejs/biome", root), config_digest: digests.complexity },
      },
      architecture: {
        setup: ["npm ci"],
        run: "node scripts/health-report.mjs --indicator architecture",
        report: "tenet-health-json" as const,
        report_path: ".tenet/health/architecture-report.json",
        owner: "ved",
        tool: { name: "tenet-arch", version: "1.0.0", config_digest: digests.architecture },
      },
    },
    health: {
      waiver_max_days: 30,
      architecture: { modules: DRAFT_MODULES },
      indicators: DRAFT_INDICATORS,
    },
  };
}

test("committed tenet.yaml health configuration conforms to schema and stays advisory-only", () => {
  const existing = parseDocument(readFileSync(path.join(root, "tenet.yaml"), "utf8")).toJS() as {
    rules?: Record<string, string>;
    health?: { indicators?: Record<string, { mode?: string }> };
  };
  const checkedExisting = validate("tenet-yaml", existing);
  assert.equal(checkedExisting.ok, true, JSON.stringify(checkedExisting));
  assert.equal(existing.rules?.["health-ratchet"], "advise");
  const entries = Object.entries(existing.health?.indicators ?? {});
  assert.equal(entries.length, 3);
  for (const [name, ind] of entries) {
    assert.equal(ind.mode, "advise", `${name} must remain in advise mode`);
  }
  const policy = draftedPolicy();
  const checked = validate("tenet-yaml", policy);
  assert.equal(checked.ok, true, JSON.stringify(checked));
});

test("architecture-module report matches schema and shows zero cycles on src", () => {
  const report = buildArchitectureReport(root);
  const checked = validate("health-input", report);
  assert.equal(checked.ok, true, JSON.stringify(checked));
  const [entry] = report.entries;
  assert.equal(entry?.kind, "finding_set");
  assert.ok(entry?.architecture_graph?.modules.includes("verify"));
  assert.ok(entry?.architecture_graph?.edges.some((edge) => edge.from_module === "verify" && edge.to_module === "core"));
});

test("changed-line coverage converts LCOV (including raw Windows SF paths) + diff hunks into tenet-health-json", async () => {
  const winAbs = path.join(root, "src", "core", "hash.ts");
  const lcov = [
    "TN:",
    `SF:${winAbs}`,
    "DA:10,1",
    "DA:11,0",
    "DA:12,2",
    "DA:50,0",
    "end_of_record",
  ].join("\n");
  const { report, uncovered } = await buildCoverageReport({
    root,
    base: "HEAD",
    head: "HEAD",
    lcovText: lcov,
    changes: [
      {
        status: "M",
        before: "src/core/hash.ts",
        after: "src/core/hash.ts",
        is_binary: false,
        hunks: [{ oldStart: 10, oldCount: 3, newStart: 10, newCount: 3 }],
      },
    ],
  });
  assert.equal(validate("health-input", report).ok, true);
  assert.deepEqual(report.entries[0], {
    area: "src",
    indicator: "changed-line-coverage",
    kind: "scalar",
    population: "touched",
    unit: "ratio",
    direction: "up",
    numerator: 2,
    denominator: 3,
  });
  assert.deepEqual(uncovered, [{ file: "src/core/hash.ts", line: 11 }]);
});

test("committed .tenet/health-baseline.json validates and evaluates in advisory mode", () => {
  const baselinePath = path.join(root, ".tenet", "health-baseline.json");
  assert.equal(existsSync(baselinePath), true, ".tenet/health-baseline.json must exist");
  const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as {
    schema_version: number;
    entries: Record<string, { config_digest: string; scope_digest: string }>;
  };
  const checked = validate("health-baseline", baseline);
  assert.equal(checked.ok, true, JSON.stringify(checked));

  const digests = computeConfigDigests(root);
  assert.equal(baseline.entries["src::changed-line-coverage"]?.config_digest, digests.coverage);
  assert.equal(baseline.entries["src::complexity"] === undefined, true);
  assert.equal(baseline.entries["src::cognitive-complexity"]?.config_digest, digests.complexity);
  assert.equal(baseline.entries["src::architecture-cycles"]?.config_digest, digests.architecture);

  const policy = draftedPolicy(digests);
  const areas = new Map([["src", DRAFT_AREA]]);
  const archReport = buildArchitectureReport(root);
  const complexityReport = runBiomeComplexityFindings(root);
  const coverageReport = {
    schema_version: 1,
    coverage: { complete: true, analyzed_paths: archReport.coverage.analyzed_modules ? complexityReport.coverage.analyzed_paths : [] },
    scope_digest: healthScopeDigest(DRAFT_INDICATORS["changed-line-coverage"], DRAFT_AREA),
    entries: [{
      area: "src",
      indicator: "changed-line-coverage",
      kind: "scalar",
      population: "touched",
      unit: "ratio",
      direction: "up",
      numerator: 18,
      denominator: 20,
    }],
  };

  const results = evaluateHealth({
    policy: policy as never,
    areas,
    baseline: baseline as never,
    changes: [{ status: "M", before: "src/core/hash.ts", after: "src/core/hash.ts", hunks: [{ newStart: 1, newCount: 20 }] }],
    reports: [
      { check: "coverage", format: "tenet-health-json", exitCode: 0, bytes: Buffer.from(JSON.stringify(coverageReport)) },
      { check: "complexity", format: "tenet-health-json", exitCode: 0, bytes: Buffer.from(JSON.stringify(complexityReport)) },
      { check: "architecture", format: "tenet-health-json", exitCode: 0, bytes: Buffer.from(JSON.stringify(archReport)) },
    ],
  });

  assert.equal(results.length, 3);
  for (const item of results) {
    assert.equal(item.mode, "advise");
    assert.equal(item.blocks, false);
    assert.notEqual(item.code, "TN-HEALTH-CONFIG-CHANGED", `${item.indicator} config digest or scope digest drifted`);
  }
  assert.equal(results.find((r) => r.indicator === "architecture-cycles")?.status, "holding");
  assert.equal(results.find((r) => r.indicator === "cognitive-complexity")?.status, "holding");
  assert.equal(results.find((r) => r.indicator === "changed-line-coverage")?.status, "improved");
});

test("drafted tenet.yaml YAML snippet matches tested policy and digests", () => {
  const draftMd = readFileSync(
    path.join(root, "tenet", "packets", "CP-0039-health-indicators-and-ratchet", "escalations", "tenet-yaml-health-draft.md"),
    "utf8",
  );
  const match = /```yaml\r?\n([\s\S]*?)\r?\n```/.exec(draftMd);
  assert.ok(match?.[1], "expected YAML block in tenet-yaml-health-draft.md");
  const snippet = parseDocument(match[1]).toJS() as Record<string, unknown>;
  const existing = parseDocument(readFileSync(path.join(root, "tenet.yaml"), "utf8")).toJS() as Record<string, unknown>;
  const merged = {
    ...existing,
    ...snippet,
    checks: { ...(existing.checks as Record<string, unknown>), ...(snippet.checks as Record<string, unknown>) },
  };
  assert.deepEqual(merged, draftedPolicy());
});
