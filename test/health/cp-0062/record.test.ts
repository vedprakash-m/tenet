import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { jcs, sha256 } from "../../../dist/core/hash.js";
import { renderCheckSummary } from "../../../dist/verify/card.js";
import { decisionRevision } from "../../../dist/verify/decisions.js";
import { healthScopeDigest } from "../../../dist/verify/health.js";
import { overlayPath } from "../../../dist/verify/health-tighten.js";
import { record } from "../../../dist/verify/record.js";
import { persistDecisionAnswer } from "../../../dist/verify/records.js";

// CP-0062 in the CP-0046 record flow: a default-branch run whose signed record is kept tightens the baseline through
// its own signed snapshot and records-ref swap. A pull request run never writes the overlay.
const input = JSON.parse(readFileSync(path.resolve("pkg/conformance/health/p08-native-enforce/input.json"), "utf8"));
const report = JSON.parse(readFileSync(path.resolve("pkg/conformance/health/n26-one-line-regression/report.json"), "utf8"));
// One passing unit test is reported. A default-branch run has no acceptance block, so at verify level it concludes
// failure and the run_complete gate keeps the overlay (an open question in the escalation).
const policy = { ...input.policy, checks: { ...input.policy.checks, unit: { run: "npm test", report: "junit" } } };
const indicator = policy.health.indicators["payment-health"];
const scope = healthScopeDigest(indicator, { ...policy.areas.payments, source: "tenet.yaml" });
report.scope_digest = scope;
const [finding] = report.entries[0].findings;
const key = "sha256:" + sha256(jcs({ rule_id: finding.rule_id, file: finding.file, symbol: finding.symbol, snippet_hash: finding.snippet_hash }));
const baseline = structuredClone(input.baseline);
baseline.entries["payments::payment-health"].scope_digest = scope;
baseline.entries["payments::payment-health"].allowed_counts = { [key]: 2 };
const pair = generateKeyPairSync("ed25519");
const signingKey = { key_id: "fixture-key", private_key: pair.privateKey };

function repository(regressed = false) {
  const cwd = mkdtempSync(path.join(realpathSync(tmpdir()), "tenet-tighten-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "test@example.test");
  git("config", "user.name", "Test");
  git("config", "core.autocrlf", "false");
  const write = (files: Record<string, string>) => {
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(path.join(cwd, path.dirname(name)), { recursive: true });
      writeFileSync(path.join(cwd, name), content);
    }
    git("add", ".");
  };
  const floor = structuredClone(baseline);
  if (regressed) floor.entries["payments::payment-health"].allowed_counts = {};
  const shared = { "tenet.yaml": JSON.stringify(policy), ".tenet/health-baseline.json": JSON.stringify(floor) };
  write({ ...shared, "src/payments/a.ts": "before\n" });
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  write({ "src/payments/a.ts": "after\n" });
  git("commit", "-qm", "tested");
  return { cwd, base, tested: git("rev-parse", "HEAD") };
}

function memoryStore() {
  const files: Record<string, string> = {};
  let version = 0;
  return {
    files,
    read: async () => ({ tip: String(version), files: { ...files } }),
    readDecisions: async () => ({ tip: String(version), files: { ...files } }),
    write: async (snapshot: { tip: string | null }, changed: Record<string, string>) => {
      if (snapshot.tip !== String(version)) return false;
      Object.assign(files, changed);
      version += 1;
      return true;
    },
  };
}

async function run(pulls: number[], options: { regressed?: boolean; request?: boolean } = {}) {
  const { cwd, base, tested } = repository(options.regressed);
  try {
    const repositoryName = "tenet/fixture";
    const at = "2026-12-08T12:00:00Z";
    const workflowRun = { id: "42", attempt: 1, workflow: "Tenet tests", head: tested, repository: repositoryName, startedAt: at };
    const bytes = Buffer.from(JSON.stringify(report));
    const junit = Buffer.from('<testsuite><testcase name="pays once"></testcase></testsuite>');
    const bundle = {
      schema_version: 1, "x-repository": repositoryName,
      run: { id: workflowRun.id, attempt: 1, workflow: workflowRun.workflow, job: "test", index: 0 },
      tested: { commit: tested, kind: "head", head: tested, base }, ...(pulls.length ? { pr: pulls[0] } : {}),
      checks: [{ name: "check-payments", exit_code: 0, outcome: "success", duration_ms: 3, report: "reports/payment.json",
        inputs: policy.checks["check-payments"].inputs, report_sha256: sha256(bytes) },
      { name: "unit", exit_code: 0, outcome: "success", duration_ms: 2, report: "report.xml", report_sha256: sha256(junit), inputs: [] }],
    };
    const files = new Map([["bundle.json", Buffer.from(JSON.stringify(bundle))], ["reports/payment.json", bytes], ["report.xml", junit]]);
    const records = memoryStore();
    const evidence = memoryStore();
    const published: string[] = [];
    const result = await record({ kind: "workflow_run", repository: repositoryName, run: workflowRun, base, pulls }, {
      check: async () => ({ findings: [] }), touched: async () => [], deltas: async () => [],
      verifyLock: async () => {}, specification: async () => ({
        blessed: false, requirements: [], protected: [], workflow_changed: false, blessings_changed: [],
      }),
    }, {
      cwd, now: () => new Date(at), version: "0.2.0", render: renderCheckSummary, waitForRetry: async () => {},
      checkout: async () => ({ cwd, stale: false, close: async () => {} }),
      records, evidence, signingKey,
      forge: {
        getPullRequest: async (number: number) => ({ number, head: tested, base, body: "", author: "author" }),
        findPullRequests: async () => [], upsertCheckRun: async () => {}, latestRun: async () => workflowRun,
        downloadBundles: async () => ({ bundles: [{ bundle, files }], missing: 0, total: 1 }),
        ...(options.request ? { postDecisionRequest: async (_number: number, markdown: string) => {
          published.push(markdown);
          return { visible_source_id: "request-1", presented_at: at };
        } } : {}),
      },
    });
    return { result, records, evidence, tested, base, published };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("[R-175] an unsuccessful default-branch run is ineligible and never writes the overlay", async () => {
  const { result, records, evidence } = await run([]);
  assert.equal(result.card.health?.totals.improved, 1);
  assert.notEqual(result.conclusion, "success");
  assert.equal(records.files[overlayPath], undefined);
  assert.equal(Object.keys(evidence.files).some((name) => name.includes("health")), false);
});

test("[R-175] a pull request run never writes the overlay", async () => {
  const { records } = await run([1]);
  assert.equal(records.files[overlayPath], undefined);
});

test("a real health-regression answer binds schema-valid Git revisions", async () => {
  const { result, records, tested, base, published } = await run([1], { regressed: true, request: true });
  assert.equal(result.card.health?.totals.regressed, 1);
  assert.equal(published.length, 1);
  const raw = Object.entries(records.files).find(([name]) => name.startsWith("decisions/requests/"))?.[1];
  assert.ok(raw);
  const request = JSON.parse(raw);
  const answer = await persistDecisionAnswer({
    pr: 1, store: records, current: { evaluation_id: request.evaluation_id, commit: tested },
    event: {
      kind: "issue_comment", repository: "tenet/fixture", source_id: "99", content_digest: "abc",
      created_at: "2026-12-08T12:01:00Z", actor_login: "pay-owner",
      body: `/tenet waive payment-health @${request.evaluation_id} approved`,
    },
    wait: async () => {},
  });
  assert.equal(answer.kept, true);
  assert.equal(answer.result.decision?.kind, "waive");
  assert.equal(request.subject.digest, `sha1:${tested}`);
  assert.equal(request.subject.base, `sha1:${base}`);
  assert.equal(request.policy_revision, `sha1:${base}`);
});

test("health decision revisions preserve SHA-1 and SHA-256 Git object IDs", () => {
  assert.equal(decisionRevision("a".repeat(40)), `sha1:${"a".repeat(40)}`);
  assert.equal(decisionRevision("b".repeat(64)), `sha256:${"b".repeat(64)}`);
  assert.equal(decisionRevision(`sha1-${"a".repeat(40)}`), `sha1:${"a".repeat(40)}`);
  assert.equal(decisionRevision(`sha256:${"b".repeat(64)}`), `sha256:${"b".repeat(64)}`);
  assert.throws(() => decisionRevision("invalid"), /invalid Git revision/);
});
