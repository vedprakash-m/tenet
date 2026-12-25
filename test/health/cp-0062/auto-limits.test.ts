import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { jcs, sha256 } from "../../../dist/core/hash.js";
import { renderCheckSummary } from "../../../dist/verify/card.js";
import { GitEvidence } from "../../../dist/verify/evidence.js";
import { healthScopeDigest } from "../../../dist/verify/health.js";
import { overlayPath } from "../../../dist/verify/health-tighten.js";
import { record } from "../../../dist/verify/record.js";
import { GitRecords } from "../../../dist/verify/records.js";

// CP-0062 turned on by `health.auto_tighten`, through the real recorder and real GitRecords against a bare origin: a
// default-branch run tightens the baseline and the next change is judged by the stricter limit.
const input = JSON.parse(readFileSync(path.resolve("pkg/conformance/health/p08-native-enforce/input.json"), "utf8"));
const template = JSON.parse(readFileSync(path.resolve("pkg/conformance/health/n26-one-line-regression/report.json"), "utf8"));
const indicator = input.policy.health.indicators["payment-health"];
const scope = healthScopeDigest(indicator, { ...input.policy.areas.payments, source: "tenet.yaml" });
const [finding] = template.entries[0].findings;
const fingerprint = "sha256:" + sha256(jcs({ rule_id: finding.rule_id, file: finding.file, symbol: finding.symbol, snippet_hash: finding.snippet_hash }));
const baseline = structuredClone(input.baseline);
baseline.entries["payments::payment-health"].scope_digest = scope;
baseline.entries["payments::payment-health"].allowed_counts = { [fingerprint]: 3 };
const signingKey = { key_id: "fixture-key", private_key: generateKeyPairSync("ed25519").privateKey };
const name = "tenet/fixture";
const at = "2026-12-08T12:00:00Z";

function project(autoTighten: boolean | undefined) {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), "tenet-auto-"));
  const cwd = path.join(root, "work");
  const origin = path.join(root, "origin.git");
  mkdirSync(cwd);
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  execFileSync("git", ["init", "-q", "--bare", origin]);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.test");
  git("config", "user.name", "Test");
  git("config", "core.autocrlf", "false");
  git("remote", "add", "origin", origin);
  const policy = structuredClone({ ...input.policy, checks: { ...input.policy.checks, unit: { run: "npm test", report: "junit" } } });
  if (autoTighten !== undefined) policy.health.auto_tighten = autoTighten;
  const commit = (message: string, files: Record<string, string>) => {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.join(cwd, path.dirname(file)), { recursive: true });
      writeFileSync(path.join(cwd, file), content);
    }
    git("add", ".");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  commit("base", { "tenet.yaml": JSON.stringify(policy), ".tenet/health-baseline.json": JSON.stringify(baseline),
    "src/payments/a.ts": "before\n" });
  return { cwd, git, commit, policy, records: new GitRecords(cwd), evidence: new GitEvidence(cwd),
    close: () => rmSync(root, { recursive: true, force: true }) };
}

/** One recorded run: a default-branch push when `pull` is undefined, else that pull request. */
async function run(site: ReturnType<typeof project>, id: string, count: number, pull?: number, checkFails = false, queued = false) {
  const base = site.git("rev-parse", "main");
  if (pull) site.git("checkout", "-q", "-B", `change-${id}`, "main");
  const tested = site.commit(`change ${id}`, { "src/payments/a.ts": `after ${id}\n` });
  const report = { ...template, scope_digest: scope,
    entries: [{ ...template.entries[0], findings: Array.from({ length: count }, (_, i) => ({ ...finding, line: i + 1, end_line: i + 1 })) }] };
  const workflowRun = { id, attempt: 1, workflow: "Tenet tests", head: tested, repository: name, startedAt: at,
    ...(pull ? {} : { branch: "main" }), ...(queued || !pull ? { default_branch: "main" } : {}), ...(queued ? { event: "merge_group" } : {}) };
  const bytes = Buffer.from(JSON.stringify(report));
  const junit = Buffer.from('<testsuite><testcase name="pays once"></testcase></testsuite>');
  const bundle = {
    schema_version: 1, "x-repository": name,
    run: { id, attempt: 1, workflow: workflowRun.workflow, job: "test", index: 0 },
    tested: { commit: tested, kind: queued ? "merge-candidate" : "head", head: tested, base }, ...(pull && !queued ? { pr: pull } : {}),
    ...(queued ? { "x-candidate-id": `candidate-${id}`, "x-candidate-ref": `refs/heads/queue/${id}`, "x-member-work": [`pr-${pull}`] } : {}),
    checks: [{ name: "check-payments", exit_code: 0, outcome: "success", duration_ms: 3, report: "reports/payment.json",
      inputs: site.policy.checks["check-payments"].inputs, report_sha256: sha256(bytes) },
    { name: "unit", exit_code: checkFails ? 1 : 0, outcome: checkFails ? "failure" : "success", duration_ms: 2,
      report: "report.xml", report_sha256: sha256(junit), inputs: [] }],
  };
  const files = new Map([["bundle.json", Buffer.from(JSON.stringify(bundle))], ["reports/payment.json", bytes], ["report.xml", junit]]);
  const result = await record({ kind: "workflow_run", repository: name, run: workflowRun,
    ...(queued ? { base } : pull ? { base, pulls: [pull] } : { pulls: [] }) }, {
    check: async () => ({ findings: [] }), touched: async () => [], deltas: async () => [],
    verifyLock: async () => {}, specification: async () => ({
      blessed: false, requirements: [], protected: [], workflow_changed: false, blessings_changed: [],
    }),
  }, {
    cwd: site.cwd, now: () => new Date(at), version: "0.2.0", render: renderCheckSummary, waitForRetry: async () => {},
    checkout: async () => ({ cwd: site.cwd, stale: false, close: async () => {} }),
    currentCandidateRevision: async (ref: string) => ref === "refs/heads/main" ? base : tested,
    records: site.records, evidence: site.evidence, signingKey,
    forge: {
      getPullRequest: async (number: number) => ({ number, head: tested, base, body: "", author: "author" }),
      findPullRequests: async () => [], upsertCheckRun: async () => {}, latestRun: async () => workflowRun,
      downloadBundles: async () => ({ bundles: [{ bundle, files }], missing: 0, total: 1 }),
    },
  });
  if (pull) site.git("checkout", "-q", "main");
  const raw = (await site.records.read([overlayPath])).files[overlayPath];
  return { ...result, overlay: raw?.startsWith("{") ? JSON.parse(raw) : undefined };
}

const allowed = (overlay: { entries: Record<string, { allowed_counts: Record<string, number> }> }) =>
  overlay.entries["payments::payment-health"]!.allowed_counts[fingerprint];

test("[R-175] with the key, a default-branch run tightens and the next change is judged by the stricter limit", async (t) => {
  const site = project(true);
  t.after(site.close);
  const main = await run(site, "1", 1);
  assert.equal(allowed(main.overlay), 1);
  // The pull-request-only acceptance rule still shows on the card; it does not stop the tighten.
  assert.deepEqual(main.card.rules.map(({ rule }) => rule), ["acceptance-passed"]);

  const change = await run(site, "2", 2, 7);
  assert.equal(change.card.health?.totals.regressed, 1, "2 findings pass the reviewed 3 and fail the automatic 1");
  assert.equal(change.conclusion, "failure");
  assert.equal(allowed(change.overlay), 1, "a pull request never writes");
});

test("[R-175] with the key, a failed check keeps the overlay", async (t) => {
  const site = project(true);
  t.after(site.close);
  const main = await run(site, "1", 1, undefined, true);
  assert.equal(main.overlay, undefined);
});

test("[R-175] without the key nothing is written and the reviewed limit judges", async (t) => {
  const site = project(undefined);
  t.after(site.close);
  const main = await run(site, "1", 1);
  assert.equal(main.overlay, undefined);
  const change = await run(site, "2", 2, 7);
  assert.equal(change.card.health?.totals.regressed, 0);
});

const why = (card: { why: { text: string }[] }) => card.why.map(({ text }) => text).join("\n");

test("[R-175] turned off again, a left-over overlay no longer judges or holds a change", async (t) => {
  const site = project(true);
  t.after(site.close);
  await run(site, "1", 1);
  const off = structuredClone(site.policy);
  off.health.auto_tighten = false;
  site.commit("turn automatic limits off", { "tenet.yaml": JSON.stringify(off) });
  const change = await run(site, "2", 2, 7, false, true);
  assert.equal(change.card.health?.totals.regressed, 0);
  assert.match(why(change.card), /merge safety: (detected|refused)/);
  assert.doesNotMatch(why(change.card), /basis_changed|automatic health/);
});

for (const [setting, verdict] of [[false, /merge safety: (detected|refused)/], [undefined, /merge safety: unavailable/]] as const) {
  test(`[R-175] a damaged left-over overlay with auto_tighten ${setting ?? "absent"}`, async (t) => {
    const site = project(setting);
    t.after(site.close);
    const empty = await site.records.read([overlayPath]);
    assert.equal(await site.records.write(empty, { [overlayPath]: "not json\n" }, "damage"), true);
    const change = await run(site, "2", 1, 7, false, true);
    assert.match(why(change.card), verdict);
  });
}

test("[R-175] an overlay that cannot be read gives no permission", async (t) => {
  const site = project(true);
  t.after(site.close);
  const empty = await site.records.read([overlayPath]);
  assert.equal(await site.records.write(empty, { [overlayPath]: "not json\n" }, "damage"), true);
  const change = await run(site, "2", 1, 7);
  assert.equal(change.conclusion, "failure");
  assert.ok(change.card.degraded.includes("automatic health limits could not be read"));
});

test("[R-175] the proof card says why an automatic limit was refused", async (t) => {
  const site = project(true);
  t.after(site.close);
  const empty = await site.records.read([overlayPath]);
  assert.equal(await site.records.write(empty, { [overlayPath]: "not json\n" }, "damage"), true);
  const main = await run(site, "1", 1);
  assert.match(why(main.card), /automatic health limits not tightened: the saved limits could not be read/);
});
