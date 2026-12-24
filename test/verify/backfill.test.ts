import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { buildVerify } from "./build.ts";

buildVerify();
const {
  backfillPullRequest,
  markBackfilled,
  repositoryFromRemote,
  validateHistoricalCard,
  validateHistoricalEvidence,
  writeBackfilledRecord,
} = await import("../../dist/verify/backfill.js");
const { emptyDeps } = await import("./build.ts");
const { tmpRepo } = await import("../helpers/tmpRepo.ts");
const { validate } = await import("../../dist/core/schema.js");
const { parseDryRun, parsePullRequests, runBackfill } = await import("../../scripts/backfill-records.mjs");

const repository = "fixture/history";
const head = "a".repeat(40);
const base = "b".repeat(40);
const merge = "c".repeat(40);
const mergedAt = "2026-11-23T10:30:00Z";
const run = {
  id: "42",
  attempt: 3,
  workflow: "Tenet tests",
  path: ".github/workflows/ci.yml",
  head,
  repository,
  startedAt: "2026-11-23T10:00:00Z",
};
const pr = {
  number: 224,
  body: "## Acceptance\n- [AB-1] keep proof",
  head,
  base,
  sourceId: "9001",
  url: "https://github.com/fixture/history/pull/224",
  headRepository: repository,
  baseRepository: repository,
  mergedAt,
  mergedBy: "reviewer",
  mergeCommit: merge,
};
const bundle = {
  schema_version: 1,
  "x-repository": repository,
  pr: pr.number,
  run: { id: run.id, attempt: run.attempt, workflow: run.workflow, job: "test", index: 0 },
  tested: { commit: head, head, base, kind: "head" },
  checks: [],
};
const evidence = {
  pr,
  run,
  downloaded: {
    total: 1,
    missing: 0,
    bundles: [{ bundle, files: new Map() }],
    artifacts: [{ id: "7002", name: "tenet-bundle-test", url: "https://api.github.com/artifact/7002" }],
  },
  reviews: [{
    id: "8003",
    state: "APPROVED",
    commit: head,
    submittedAt: "2026-11-23T10:20:00Z",
    actor: "reviewer",
    contentDigest: "sha256:" + "d".repeat(64),
    url: "https://github.com/fixture/history/pull/224#pullrequestreview-8003",
  }],
};
const card = {
  schema_version: 1,
  evaluation_id: "a".repeat(16),
  tested: { commit: head, kind: "head", head, base },
  acceptance_digest: "e".repeat(64),
  requirements: [],
  items: [],
  tests: { report: "ok", total: 1, passed: 1, failed: 0, skipped: 0, failing: [] },
  weakening: { found: false, by: [], not_checked: [] },
  workflow_changed: false,
  protected: [],
  blessings_changed: [],
  deltas: [],
  rules: [],
  badge: "verified-on-ci",
  why: [],
  degraded: [],
};

test("[AB-1] historical backfill forwards job rerun evidence and refuses when it cannot be proven", async (t) => {
  const repo = await tmpRepo("backfill-job-reran");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  await repo.write("README.md", "# Fixture\n");
  await repo.write("tenet.yaml", "standard: 0.4.3\nlevel: observe\npaths: {records: tenet}\nchecks: {unit: {run: npm test, report: junit}}\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "fixture"]);
  const revision = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["remote", "add", "origin", repo.path]);
  repo.git(["update-ref", "refs/pull/224/head", revision]);
  repo.git(["update-ref", "refs/pull/224/merge", revision]);
  const historical = { ...pr, head: revision, base: revision };
  const current = { ...run, head: revision };
  const xml = Buffer.from('<testsuite><testcase name="[AB-1] keep proof"></testcase></testsuite>');
  const hash = createHash("sha256").update(xml).digest("hex");
  const localBundle = {
    ...bundle,
    run: { ...bundle.run, attempt: 2 },
    tested: { ...bundle.tested, commit: revision, head: revision, base: revision },
    checks: [{ name: "unit", exit_code: 0, outcome: "success", duration_ms: 2, report: "report.xml", report_sha256: hash, inputs: [] }],
  };
  const downloaded = { ...evidence.downloaded, bundles: [{
    bundle: localBundle,
    files: new Map([["bundle.json", Buffer.from(JSON.stringify(localBundle))], ["report.xml", xml]]),
    artifact_created_at: "2026-11-23T10:10:00Z",
  }] };
  const store = memoryStore();
  const forge = {
    async getPullRequest() { return historical; },
    async latestRun() { return current; },
    async downloadBundles() { return downloaded; },
    async pullRequestReviews() { return []; },
    async jobReran(_run: typeof current, job: typeof localBundle.run, created?: string) {
      assert.equal(job.attempt, 2);
      assert.equal(created, "2026-11-23T10:10:00Z");
      return false;
    },
  };
  const options = { cwd: repo.path, forge, records: store, version: "0.4.3", dryRun: true };
  const deps = { ...emptyDeps, verifyLock: async () => {} };
  const result = await backfillPullRequest(repository, historical.number, deps, options);
  assert.equal(result.card.tested.head, revision);
  assert.equal(store.writes, 0);
  for (const reran of [undefined, null, true]) {
    await assert.rejects(backfillPullRequest(repository, historical.number, deps, {
      ...options, forge: { ...forge, ...(reran === undefined ? { jobReran: undefined } : { jobReran: async () => reran }) },
    }), /historical evidence is incomplete/);
  }
});

function memoryStore() {
  let tip: string | null = null;
  const files: Record<string, string> = {};
  let reads = 0;
  let writes = 0;
  return {
    files,
    get reads() { return reads; },
    get writes() { return writes; },
    async read() {
      reads += 1;
      return { tip, files: { ...files } };
    },
    async write(snapshot: { tip: string | null }, changed: Record<string, string>) {
      writes += 1;
      if (snapshot.tip !== tip) return false;
      Object.assign(files, changed);
      tip = String(writes);
      return true;
    },
  };
}

test("workflow script accepts explicit PR lists and defaults to output-only", () => {
  assert.deepEqual(parsePullRequests("12, 34 12"), [12, 34]);
  assert.throws(() => parsePullRequests("12, nope"), /positive pull request/);
  assert.equal(parseDryRun(undefined), true);
  assert.equal(parseDryRun("true"), true);
  assert.equal(parseDryRun("false"), false);
  assert.throws(() => parseDryRun("yes"), /true or false/);
});

test("workflow script refuses an untrusted Actions ref before any network work", async () => {
  await assert.rejects(() => runBackfill({
    GITHUB_ACTIONS: "true",
    GITHUB_REF: "refs/heads/feature",
    TENET_TRUSTED_REF: "refs/heads/main",
  }), /trusted main/);
});

test("historical evidence binds the final head and surviving source identities", () => {
  assert.equal(repositoryFromRemote("git@github.com:fixture/history.git"), repository);
  assert.equal(repositoryFromRemote("https://github.com/fixture/history"), repository);
  validateHistoricalEvidence(repository, pr, run, evidence.downloaded);
  const backfilled = markBackfilled(card, repository, evidence);
  assert.equal(validate("proof-card", backfilled).ok, true);
  assert.equal(backfilled.badge, "advisory");
  assert.deepEqual(backfilled["x-backfilled"].strength, { provenance: "ci", independence: "self" });
  assert.equal(backfilled["x-backfilled"].state, "backfilled");
  assert.equal(backfilled["x-backfilled"].pull_request.final_head, head);
  assert.equal(backfilled["x-backfilled"].pull_request.head_repository, repository);
  assert.equal(backfilled["x-backfilled"].pull_request.merge_commit, merge);
  assert.equal(backfilled["x-backfilled"].ci.run, "42");
  assert.equal(backfilled["x-backfilled"].ci.attempt, 3);
  assert.equal(backfilled["x-backfilled"].ci.artifacts[0]?.id, "7002");
  assert.equal(backfilled["x-backfilled"].reviews[0]?.id, "8003");
  validateHistoricalCard(pr, backfilled);
});

test("historical backfill refuses missing or identity-mismatched evidence", () => {
  assert.throws(() => validateHistoricalEvidence(repository, pr, run, {
    ...evidence.downloaded,
    missing: 1,
  }), /incomplete/);
  assert.throws(() => validateHistoricalEvidence(repository, pr, run, {
    ...evidence.downloaded, bundles: [{ ...evidence.downloaded.bundles[0]!, bundle: { ...bundle, run: { ...bundle.run, attempt: 4 } } }],
  }), /does not match/);
  assert.throws(() => validateHistoricalEvidence(repository, { ...pr, head: "f".repeat(40) },
    run, evidence.downloaded), /does not match/);
  assert.throws(() => validateHistoricalCard(pr, {
    ...card,
    tested: { ...card.tested, head: "f".repeat(40) },
  }), /final head and base/);
  assert.throws(() => validateHistoricalCard(pr, {
    ...card,
    degraded: ["not checked: bundle refused (TN-RECORD-BUNDLE)"],
  }), /incomplete/);
});

test("dry-run never touches the records store and rerunning a backfill is a no-op", async () => {
  const backfilled = markBackfilled(card, repository, evidence);
  const dry = memoryStore();
  assert.equal(await writeBackfilledRecord(dry, evidence, backfilled, { dryRun: true }), false);
  assert.equal(dry.reads, 0);
  assert.equal(dry.writes, 0);

  const store = memoryStore();
  assert.equal(await writeBackfilledRecord(store, evidence, backfilled, { dryRun: false }), true);
  assert.equal(store.writes, 1);
  assert.equal(await writeBackfilledRecord(store, evidence, backfilled, { dryRun: false }), true);
  assert.equal(store.writes, 1);
  assert.match(store.files["proof/pr-224/" + card.evaluation_id + "/42-3.json"] ?? "",
    /"state":"backfilled"/);
});
