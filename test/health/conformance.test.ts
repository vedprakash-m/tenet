import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { mapDiff } from "../../dist/core/diff-mapper.js";
import { jcs, sha256 } from "../../dist/core/hash.js";
import { messageTemplates } from "../../dist/core/messages.js";
import { readHealthReport } from "../../dist/reports/health.js";
import { weakening } from "../../dist/reports/weakening.js";
import { enforceHealthScope, evaluateHealth, healthAreaSourceDigest } from "../../dist/verify/health.js";
import { defaultHealthWaiverExpiry, evaluateHealthWaiver, healthCounters, healthTamper } from "../../dist/verify/health-governance.js";
import { healthCard } from "../../dist/verify/health-record.js";
import { renderCard, renderCheckSummary } from "../../dist/verify/card.js";
import { renderRecordSummary, sharedSummaryLayout } from "../../dist/verify/record.js";
import { recordsFiles } from "../../dist/verify/records.js";

const root = path.resolve("pkg/conformance/health");
const names = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name);
assert.equal(names.length, 90);
// Case inputs intentionally carry partial and deliberately invalid policy objects.
const json = (filename: string) => JSON.parse(readFileSync(filename, "utf8"));

function project(actual: any, expected: any): any {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return actual;
    assert.equal(actual.length, expected.length);
    return expected.map((item, index) => project(actual[index], item));
  }
  if (expected && typeof expected === "object") {
    if (!actual || typeof actual !== "object") return actual;
    return Object.fromEntries(Object.entries(expected).map(([key, item]) => [key, project(actual[key], item)]));
  }
  return actual;
}

function areaFacts(input: any) {
  const areas = new Map();
  for (const [name, area] of Object.entries(input.policy.areas ?? {}) as [string, any][]) {
    const pinned = input.digest_inputs?.find(({ object }: any) => object.area === name)?.object.area_source_digest;
    areas.set(name, { ...area, source: "tenet.yaml", ...(pinned ? { digest: pinned } : {}) });
  }
  return areas;
}

function changes(input: any) {
  return input.diff.map((change: any) => ({
    status: change.status,
    ...(change.old_path ? { before: change.old_path } : {}),
    ...(change.path ? { after: change.path } : {}),
    hunks: change.hunks.map((hunk: any) => ({ newStart: hunk.new_start, newCount: hunk.new_count })),
  }));
}

function evaluate(input: any, dir: string) {
  for (const { digest, object } of input.digest_inputs ?? []) assert.equal("sha256:" + sha256(jcs(object)), digest);
  const reports = input.reports.map((report: any) => ({
    check: report.check, format: report.format, exitCode: report.exit_code,
    ...(report.file ? { bytes: readFileSync(path.join(dir, report.file)) } : {}),
  }));
  const results = evaluateHealth({
    policy: input.policy, areas: areaFacts(input), changes: changes(input), reports, baseline: input.baseline,
    laneChecks: input.lane_checks, ...(input.expected_paths ? { expectedPaths: () => input.expected_paths } : {}),
  });
  const result = results.find(({ indicator }) => indicator === "payment-health") ?? results[0];
  assert.ok(result, "missing health result");
  return result;
}

async function withRepo<T>(repo: any, callback: (cwd: string, base: string, tested: string) => Promise<T>): Promise<T> {
  const parent = realpathSync(tmpdir());
  const cwd = mkdtempSync(path.join(parent, "tenet-health-"));
  const git = (args: string[], input?: string | Buffer) => execFileSync("git", args, { cwd, input, encoding: "utf8" }).trim();
  const commits = new Map<string, string>();
  const stream: string[] = [];
  let mark = 0;
  function commit(name: string, files: Record<string, string>, ancestor?: string) {
    const id = ":" + ++mark;
    const message = name + "\n";
    stream.push("commit refs/heads/" + name + "\nmark " + id + "\ncommitter Test <test@example.test> 0 +0000\n",
      "data " + Buffer.byteLength(message) + "\n" + message);
    if (ancestor) stream.push("from " + commits.get(ancestor) + "\n");
    stream.push("deleteall\n");
    for (const [filename, content] of Object.entries(files)) {
      stream.push("M 100644 inline " + JSON.stringify(filename) + "\ndata " + Buffer.byteLength(content) + "\n" + content + "\n");
    }
    stream.push("\n");
    commits.set(name, id);
  }
  try {
    git(["init", "-q"]);
    for (const [key, value] of Object.entries(repo.git_config ?? {})) git(["config", key, String(value)]);
    if (repo.merge_base) commit("common", repo.merge_base);
    commit("base", repo.base, repo.merge_base ? "common" : undefined);
    commit("tested", repo.tested, repo.merge_base ? "common" : "base");
    git(["fast-import", "--quiet"], stream.join(""));
    git(["symbolic-ref", "HEAD", "refs/heads/tested"]);
    return await callback(cwd, git(["rev-parse", "base"]), git(["rev-parse", "tested"]));
  } finally {
    const target = realpathSync(cwd);
    if (path.dirname(target) === parent && path.basename(target).startsWith("tenet-health-")) {
      rmSync(target, { recursive: true, force: true });
    }
  }
}

function syntheticTree(change: any) {
  return Object.fromEntries(Array.from({ length: change.count }, (_, index) =>
    [change.path_prefix + index, change.text_prefix + index + "\n"]));
}

async function diffFixture(input: any) {
  const repo = input.repo ?? { base: syntheticTree(input.synthetic_tree.deleted), tested: syntheticTree(input.synthetic_tree.added) };
  return withRepo(repo, async (cwd, base, tested) => {
    try {
      const result = await mapDiff(base, tested, cwd);
      const paths = result.changes.map((change) => change.after ?? change.before);
      const removedPaths = result.changes.flatMap((change) => !change.after && change.before ? [change.before] : []);
      const diff = result.changes.map((change) => change.hunks.map((hunk) => ({
        old_start: hunk.oldStart, old_count: hunk.oldCount, new_start: hunk.newStart, new_count: hunk.newCount,
      })));
      const weakened = removedPaths.length && !input.synthetic_tree ? await weakening(base, tested, { cwd }) : undefined;
      return { paths, removedPaths, diff, hunks: diff[0], weakening: weakened?.by.map(({ finding }) => finding) };
    } catch (error) {
      if ((error as any).code !== "TN-GATE-UNKNOWN") throw error;
      return { status: "unknown", reason: (error as any).reason };
    }
  });
}

function limitFixture(input: any, dir: string) {
  const generated = input.generate;
  const seed = readFileSync(path.join(dir, generated.seed));
  let report: Buffer;
  if (generated.kind === "pad-json") {
    report = Buffer.concat([seed, Buffer.alloc(generated.rawBytes - seed.length, generated.padding)]);
  } else {
    const object = JSON.parse(seed.toString("utf8"));
    if (generated.kind === "repeat-finding") object.entries[0].findings = Array.from({ length: generated.count }, () => generated.finding);
    else {
      const [, run, , key] = generated.propertyPath;
      let value = generated.leaf;
      for (let depth = 4; depth < generated.depth; depth++) value = [value];
      object.runs[run].properties[key] = value;
    }
    report = Buffer.from(JSON.stringify(object));
  }
  try { return readHealthReport(input.format, report); }
  catch (error) { return { code: (error as any).code }; }
}

async function tamperFixture(input: any) {
  function report(diff: any[], weakened: string[]) {
    const result = healthTamper(input.target_policy, diff, weakened);
    return { ...result, rule: result.rules[0] };
  }
  if (!input.before && !input.after) return report(changes(input), []);
  return withRepo({ base: input.before ?? {}, tested: input.after ?? {} }, async (cwd, base, tested) => {
    const { changes } = await mapDiff(base, tested, cwd);
    const tests = await weakening(base, tested, { cwd });
    return report(changes, tests.by.map(({ file }) => file));
  });
}

const cardSeed = path.join(root, "../card/p01-clean-pass-success/expected.json");
function results(health: any[]) {
  return health.map((value: any) => ({ ...value, blocks: value.status === "regressed" }));
}

function renderFixture(input: any, dir: string) {
  if (input.seed) {
    const card = json(path.join(dir, input.seed.model))[input.seed.modelField];
    const golden = readFileSync(path.join(dir, input.seed.markdown));
    const markdown = renderCard(card);
    const summary = renderCheckSummary(card, input.budget);
    return { markdownMatchesSeed: Buffer.from(markdown).equals(golden), summaryMatchesSeed: Buffer.from(summary).equals(golden),
      healthSections: markdown.split("\n").filter((line) => /^(Health|! Tamper watch)/.test(line)), conclusion: input.conclusion };
  }
  if (input.cards) {
    const cards = input.cards.toSorted((a: any, b: any) => a.pr - b.pr);
    const order = cards.map((item: any) => item.pr);
    const layout = sharedSummaryLayout(order.map((pr: number) => "pr-" + pr), input.budget);
    const conclusion = cards.some((item: any) => item.conclusion === "failure") ? "failure" :
      cards.some((item: any) => item.conclusion === "neutral") ? "neutral" : "success";
    return { order, headings: layout.headings, separator: "\n", overhead: layout.overhead, perPrBudget: layout.budget, conclusion };
  }
  const card = json(cardSeed).card;
  card.health = healthCard(results(input.health));
  if (!input.filler) return { summary: renderCheckSummary(card).split("\n").find((line) => line.startsWith("Health:")),
    conclusion: input.conclusion };
  Object.assign(card, { requirements: [], items: [], why: [], degraded: [], rules: [] });
  if (input.record) card.evaluation_id = input.record.evaluation_id;
  const group = card.health.sections[input.filler.section];
  group[group.length - 1] += input.filler.character.repeat(input.filler.unboundedCharacters - renderCard(card).length);
  const record = input.record;
  const run = record ? { id: record.run_id, attempt: record.attempt, startedAt: "2026-11-24T12:00:00Z" } : null;
  const result = { card, run, work: record?.work ?? "main", wrote: false, level: "verify", conclusion: input.conclusion };
  const summary = renderRecordSummary(result, renderCheckSummary, input.budget);
  const full = renderCard(card);
  if (!summary.overflow || !run) return { summaryLength: summary.text.length, overflow: summary.overflow,
    hasOverflowRef: !!card.overflow_ref, summaryMatchesFullCard: summary.text === full, conclusion: result.conclusion };
  const stored = recordsFiles({ work: result.work, run, startedAt: run.startedAt, at: run.startedAt, card, fullCard: full },
    { tip: null, files: {} });
  const pointerStart = summary.text.lastIndexOf("\n…");
  return {
    summaryLength: summary.text.length, overflow: summary.overflow, overflow_ref: card.overflow_ref,
    record: { ref: "refs/tenet/records", path: card.overflow_ref, matchesFullCard: stored[card.overflow_ref] === full,
      lineEndings: stored[card.overflow_ref]?.includes("\r") ? "CRLF" : "LF" },
    degraded: card.degraded, whyText: card.why.map(({ text }: { text: string }) => text),
    summary: { essentialPrefixLength: pointerStart, pointer: summary.text.slice(pointerStart) }, conclusion: result.conclusion,
  };
}

for (const name of names) {
  test("[R-175] independent health case " + name, async () => {
    const dir = path.join(root, name);
    const input = json(path.join(dir, "input.json"));
    const expected = json(path.join(dir, "expected.json"));
    let actual: unknown;
    switch (input.operation) {
      case "evaluate-health":
      case "normalize-health-report":
        actual = evaluate(input, dir);
        break;
      case "merge-health-policy":
        try {
          enforceHealthScope(input.policy.health.indicators["payment-health"],
            input.project_override.health.indicators["payment-health"]);
        } catch (error) { actual = { code: (error as any).code }; }
        break;
      case "map-diff":
        actual = await diffFixture(input);
        break;
      case "admit-health-report":
        actual = limitFixture(input, dir);
        break;
      case "evaluate-health-waiver":
      case "replay-health-waiver":
        actual = evaluateHealthWaiver({
          ...input, area: areaFacts(input).get(input.claim.area), indicator: input.policy.health.indicators[input.claim.id],
          evaluatedAt: new Date(input.evaluated_at),
        });
        break;
      case "issue-health-waiver":
        actual = { expiry: defaultHealthWaiverExpiry(new Date(input.issued_at), input.policy.health.waiver_max_days) };
        break;
      case "check-health-tamper":
        actual = await tamperFixture(input);
        break;
      case "health-counters":
        actual = healthCounters(input.changes, input.area_owners, new Date(input.as_of));
        break;
      case "health-counters-pair": {
        const [first, second] = input.runs.map((run: any) => healthCounters(run.changes, run.area_owners, new Date(run.as_of)));
        actual = { same: jcs(first) === jcs(second), owners: first.owners };
        break;
      }
      case "render-health-card":
        actual = renderFixture(input, dir);
        break;
      default:
        assert.fail("unsupported health case operation " + input.operation);
    }
    assert.deepEqual(project(actual, expected), expected);
  });
}

test("[R-175] area-source digest includes only ordered patterns and their effective source", () => {
  const patterns = ["src/**", "!src/generated/**"];
  const object = { source: "tenet.yaml", area: "example", patterns };
  const digest = healthAreaSourceDigest("tenet.yaml", "example", patterns);
  assert.equal(digest, "sha256:" + sha256(jcs(object)));
  assert.notEqual(healthAreaSourceDigest("codeowners", "example", patterns), digest);
  assert.notEqual(healthAreaSourceDigest("tenet.yaml", "example", [...patterns].reverse()), digest);
});

test("[R-175] health diagnostic templates match the published text", () => {
  const spec = readFileSync("tenet/specs/tech-spec/messages.md", "utf8");
  const codes = [
    "TN-GATE-SELF-WAIVE",
    "TN-HEALTH-BASELINE",
    "TN-HEALTH-CONFIG-CHANGED",
    "TN-HEALTH-INCOMPATIBLE",
    "TN-HEALTH-PROVENANCE",
    "TN-HEALTH-REGRESSED",
    "TN-WAIVER-EXPIRED",
  ] as const;
  for (const code of codes) {
    const { message, fix } = messageTemplates[code];
    assert.ok(spec.includes('| `' + code + '` | ' + message + ' | ' + fix + ' |'));
  }
});

test("[R-175] the recorder blocks a regression against the pinned policy and baseline", async () => {
  const { record } = await import("../../dist/verify/record.js");
  const { healthScopeDigest } = await import("../../dist/verify/health.js");
  const { policy, baseline } = json(path.join(root, "p08-native-enforce/input.json"));
  const indicator = policy.health.indicators["payment-health"];
  const digest = healthScopeDigest(indicator, { ...policy.areas.payments, source: "tenet.yaml" });
  baseline.entries["payments::payment-health"].scope_digest = digest;
  const report = json(path.join(root, "n26-one-line-regression/report.json"));
  report.scope_digest = digest;
  const filename = "src/payments/a.ts";
  const shared = { "tenet.yaml": JSON.stringify(policy), ".tenet/health-baseline.json": JSON.stringify(baseline) };
  await withRepo({ base: { ...shared, [filename]: "before\n" }, tested: { ...shared, [filename]: "after\n" } },
    async (cwd, base, tested) => {
      const repository = "tenet/fixture";
      const at = "2026-11-24T12:00:00Z";
      const run = { id: "42", attempt: 1, workflow: "Tenet tests", head: tested, repository, startedAt: at };
      const bytes = Buffer.from(JSON.stringify(report));
      const reportPath = "reports/payment.json";
      const bundle = {
        schema_version: 1, "x-repository": repository,
        run: { id: run.id, attempt: run.attempt, workflow: run.workflow, job: "test", index: 0 },
        tested: { commit: tested, kind: "head", head: tested, base }, pr: 1,
        checks: [{ name: "check-payments", exit_code: 0, outcome: "success", duration_ms: 3, report: reportPath,
          inputs: policy.checks["check-payments"].inputs, report_sha256: sha256(bytes) }],
      };
      const files = new Map([["bundle.json", Buffer.from(JSON.stringify(bundle))], [reportPath, bytes]]);
      const result = await record({ kind: "workflow_run", repository, run, base, pulls: [1] }, {
        check: async () => ({ findings: [] }), touched: async () => [], deltas: async () => [],
        verifyLock: async () => {}, specification: async () => ({
          blessed: false, requirements: [], protected: [], workflow_changed: false, blessings_changed: [],
        }),
      }, {
        cwd, now: () => new Date(at), version: "0.2.0", render: renderCheckSummary,
        checkout: async () => ({ cwd, stale: false, close: async () => {} }),
        records: { read: async () => ({ files: {}, tip: null }), write: async () => true },
        forge: {
          getPullRequest: async () => ({ number: 1, head: tested, base, body: "" }),
          findPullRequests: async () => [], upsertCheckRun: async () => {}, latestRun: async () => run,
          downloadBundles: async () => ({ bundles: [{ bundle, files }], missing: 0, total: 1 }),
        },
      });
      assert.equal(result.conclusion, "failure");
      assert.equal(result.card.health?.totals.regressed, 1);
      assert.match(renderCard(result.card), /TN-HEALTH-REGRESSED/);
      assert.match(renderCard(result.card), /Would have blocked: .*payment-health in payments regressed \(TN-HEALTH-REGRESSED\)/);
    });
});
