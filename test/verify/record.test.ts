import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { fakeGitHub } from "../helpers/fakeGitHub.ts";
import { buildVerify, emptyDeps } from "./build.ts";
import { packageVersion } from "../helpers/packageVersion.ts";

buildVerify();
const { record, recordAll, evaluationId, protectedDefaultBranchTip } = await import("../../dist/verify/record.js");
const { decodeBundle, readArtifact } = await import("../../dist/verify/bundle.js");
const { sha256, jcs } = await import("../../dist/core/hash.js");
const { GitHubForge, githubRequest, matchesWorkflow, workflowRun } = await import("../../dist/verify/forge.js");
const { keepRecord, recordsFiles } = await import("../../dist/verify/records.js");

const { parseDoc } = await import("../../dist/specs/parse.js");
const { sectionDigest } = await import("../../dist/specs/sections.js");
const { loadPolicy } = await import("../../dist/policy/index.js");
const { renderCheckSummary } = await import("../../dist/verify/card.js");

const repository = "fixture/checkout";
const at = "2026-11-23T10:00:00Z";
const body = "## Acceptance\nImplements: C-1\n- [AB-1] retry once\n";
const policy = { level: "observe", specs: { id_prefix: "C" }, checks: { unit: { report: "junit" } } };
const signingPair = generateKeyPairSync("ed25519");

function bundle(head: string, base: string, state = "pass", xml?: string, attempt = 1) {
  const report = Buffer.from(xml ?? (state === "malformed" ? "broken" :
    `<testsuite><testcase name="[AB-1] retry once">${state === "skip" ? "<skipped/>" : ""}</testcase></testsuite>`));
  const model = {
    schema_version: 1, "x-repository": repository,
    run: { id: "42", attempt, workflow: "Tenet tests", job: "test", index: 0 },
    tested: { commit: head, head, base, kind: "head" },
    checks: [{ name: "unit", exit_code: state === "exit" ? 3 : 0, outcome: state === "timeout" ? "timeout" : "success",
      duration_ms: 2, report: state === "missing" ? "none" : "report.xml",
      report_sha256: sha256(state === "missing" ? Buffer.alloc(0) : report), inputs: [] }],
  };
  const files = new Map([["bundle.json", Buffer.from(JSON.stringify(model))]]);
  if (state !== "missing") files.set("report.xml", report);
  return decodeBundle(files);
}

function changedBundle(head: string, base: string, change: "repository" | "run" | "commit") {
  const data = bundle(head, base);
  const bytes = data.files.get("bundle.json");
  assert.ok(bytes);
  const manifest = JSON.parse(bytes.toString("utf8"));
  if (change === "repository") manifest["x-repository"] = "other/repo";
  if (change === "run") manifest.run.id = "99";
  if (change === "commit") manifest.tested.commit = "c".repeat(40);
  const files = new Map(data.files);
  files.set("bundle.json", Buffer.from(JSON.stringify(manifest)));
  return decodeBundle(files);
}

function zip(files: Map<string, Buffer>): Buffer {
  const local: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, bytes] of files) {
    const filename = Buffer.from(name);
    const entry = Buffer.alloc(30);
    entry.writeUInt32LE(0x04034b50);
    entry.writeUInt32LE(bytes.length, 18);
    entry.writeUInt32LE(bytes.length, 22);
    entry.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt32LE(bytes.length, 20);
    central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(offset, 42);
    local.push(entry, filename, bytes);
    directory.push(central, filename);
    offset += entry.length + filename.length + bytes.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...directory, end]);
}

function memoryStore() {
  const files: Record<string, string> = {};
  let version = 0;
  return {
    files,
    read: async () => ({ tip: String(version), files: { ...files } }),
    write: async (snapshot: { tip: string }, changed: Record<string, string>) => {
      if (snapshot.tip !== String(version)) return false;
      Object.assign(files, changed);
      version += 1;
      return true;
    },
  };
}

test("recorder proves a protected default-branch tip from the run and pinned policy", () => {
  const head = "a".repeat(40);
  const raw = { id: 42, run_attempt: 1, name: "Tenet tests", head_sha: head, head_branch: "main",
    repository: { full_name: repository, default_branch: "main" }, run_started_at: at };
  const run = workflowRun(raw);
  assert.equal(run.branch, "main");
  assert.equal(run.default_branch, "main");
  assert.equal(protectedDefaultBranchTip(run, head, head), true);
  assert.equal(protectedDefaultBranchTip({ ...run, branch: "feature" }, head, head), false);
  assert.equal(protectedDefaultBranchTip(run, "b".repeat(40), head), false);
  assert.equal(protectedDefaultBranchTip({ ...run, branch: undefined }, head, head), false);
});

test("GitHub adapter uses the fake forge for pagination, shared heads, upsert, run selection and artifact retry", async () => {
  const fake = fakeGitHub();
  const head = "a".repeat(40), base = "b".repeat(40);
  const pr = (number: number, sha = head) => ({
    id: 9000 + number, number, html_url: `https://github.com/fixture/checkout/pull/${number}`,
    head: { sha, repo: { full_name: repository } }, base: { sha: base, repo: { full_name: repository } },
    body, merged_at: at, merge_commit_sha: "c".repeat(40),
  });
  const model = { id: 42, run_attempt: 1, name: "Tenet tests", head_sha: head, repository: { full_name: repository }, run_started_at: at };
  let downloads = 0;
  let prior = false;
  const archive = zip(bundle(head, base).files);
  const adapter = new GitHubForge(repository, async (method: string, resource: string, data?: unknown) => {
    fake.request(method, resource, data);
    const result = (value: unknown) => ({ status: 200, data: value });
    if (resource.includes(`/commits/${head}/pulls?`) && resource.endsWith("page=1")) return result([pr(1), ...Array.from({ length: 99 }, (_, i) => pr(i + 3, base))]);
    if (resource.includes(`/commits/${head}/pulls?`)) return result([pr(2)]);
    if (resource.endsWith("/pulls/1")) return result(pr(1));
    if (resource.includes("/pulls/1/reviews?")) return result([{
      id: 7001, state: "APPROVED", commit_id: head, submitted_at: at,
      user: { login: "reviewer" }, body: "looks good",
      html_url: "https://github.com/fixture/checkout/pull/1#pullrequestreview-7001",
    }]);
    if (resource.includes("/commits/")) return result({ check_runs: prior ? [{ id: 61, head_sha: head, name: "Tenet" }] : [] });
    if (method === "POST" || method === "PATCH") { prior = true; return result({}); }
    if (resource.includes("/actions/runs?")) return result({ workflow_runs: [model] });
    if (resource.includes("/artifacts?")) return result({ artifacts: [
      { id: 2, name: "tenet-bundle-test-0", size_in_bytes: archive.length, created_at: at, url: "https://api.github.test/artifacts/2" },
      { id: 3, name: "tenet-bundle-test-1", expired: true, created_at: at },
      { id: 4, name: "not-a-bundle", expired: true },
    ] });
    if (resource.endsWith("/artifacts/2/zip")) return ++downloads < 3 ? { status: 503, data: null } : result(archive);
    return assert.fail(resource);
  });
  assert.deepEqual(
    (await adapter.findPullRequests(head)).map((item: { number: number }) => item.number),
    [1, ...Array.from({ length: 99 }, (_, index) => index + 3), 2],
  );
  assert.equal((await adapter.getPullRequest(1)).body, body);
  assert.equal((await adapter.getPullRequest(1)).sourceId, "9001");
  assert.equal((await adapter.pullRequestReviews(1))[0]?.id, "7001");
  await adapter.upsertCheckRun({ head, summary: "one", conclusion: "success" });
  await adapter.upsertCheckRun({ head, summary: "two", conclusion: "neutral" });
  const checkRequests = fake.requests.filter((entry) => entry.method !== "GET");
  assert.deepEqual(checkRequests.map(({ method, path }) => [method, path]), [
    ["POST", "/repos/fixture/checkout/check-runs"],
    ["PATCH", "/repos/fixture/checkout/check-runs/61"],
  ]);
  const found = await adapter.latestRun(head, "Tenet tests");
  const downloaded = await adapter.downloadBundles(found);
  assert.equal(downloads, 3);
  assert.equal(downloaded.total, 2);
  assert.equal(downloaded.bundles.length, 1);
  assert.equal(downloaded.bundles[0]?.artifact_created_at, at);
  assert.equal(downloaded.missing, 1);
  assert.deepEqual(downloaded.artifacts, [{
    id: "2", name: "tenet-bundle-test-0", url: "https://api.github.test/artifacts/2",
  }]);
  assert.equal(downloaded.expiredAt, "2026-11-23");
  assert.throws(() => readArtifact(zip(new Map([["../outside", Buffer.from("fixture")]]))), /unsafe/);
});

test("records are idempotent, refuse different bytes and keep latest forward-only during races", async () => {
  const store = memoryStore();
  const entry = (id: number) => ({
    work: "pr-1", run: { id: String(id), attempt: 1 },
    startedAt: `2026-11-23T10:0${id}:00Z`, at,
    card: { evaluation_id: "a".repeat(16), rules: [{ rule: "budget", mode: "advise", would_block: true, reason: "budget" }] },
  });
  await Promise.all([5, 2, 4, 1, 3].map((id) => keepRecord(store, entry(id), async () => {})));
  assert.equal(JSON.parse(store.files["proof/pr-1/latest"]).id, "5");
  assert.equal(store.files["rules/2026-11.jsonl"].trim().split("\n").length, 5);
  assert.equal(await keepRecord(store, entry(5)), true);
  const conflict = entry(5);
  conflict.card.rules[0].reason = "different";
  assert.throws(() => recordsFiles(conflict, { tip: "", files: store.files }), /different content/);
});

test("recorder handles CI outcome rows, forks with a shared head, push, edits and records failures", async () => {
  const repo = await tmpRepo("verify-record");
  try {
    await repo.write("README.md", "baseline\n");
    repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
    const base = repo.git(["rev-parse", "HEAD"]).trim();
    await repo.write("test/retry.test.ts", 'test("[AB-1] retry once", () => {});\n');
    repo.git(["add", "."]); repo.git(["commit", "-qm", "head"]);
    const head = repo.git(["rev-parse", "HEAD"]).trim();
    const run = { id: "42", attempt: 1, workflow: "Tenet tests", head, repository, startedAt: at };
    const event = { kind: "workflow_run", repository, run, base };
    const deps = {
      ...emptyDeps,
      policy: async () => policy,
      verifyLock: async () => {},
      touched: async (_base: string, _head: string, _ids: string[], options?: { prefix?: string }) => {
        assert.equal(options?.prefix, "C");
        return [{ id: "C-1", why: "implements" as const }];
      },
      deltas: async (_base: string, _head: string, options?: { prefix?: string }) => {
        assert.equal(options?.prefix, "C");
        return [];
      },
      specification: async () => ({ blessed: true, requirements: [
        { id: "C-1", excerpt: "Retry once.", state: "blessed", recorded: "self", flags: [], blessed_digest: "sha256:abc" },
      ], blessings_changed: [] }),
    };
    for (const [state, expected, reason] of [
      ["pass", "passed", undefined], ["missing", "not-run", "not checked: test report missing"],
      ["malformed", "not-run", "not checked: test report malformed"], ["skip", "skipped", undefined],
      ["exit", "passed", "check failed after its tests passed"], ["timeout", "not-run", "not checked: check timed out"],
      ["unavailable", "not-run", "not checked: 1 of 2 bundles unavailable"], ["refused", "not-run", "not checked: bundle refused (TN-RECORD-BUNDLE)"],
      ["lost-record", "passed", "results not kept"], ["fallback", "passed", "policy failed to load at head; using previous policy from base (tenet.yaml)"],
      ["lost-second", "passed", undefined],
    ]) {
      const calls: string[] = [];
      const summaries: string[] = [];
      const pull = (number: number) => ({ number, head, base, body });
      const options = {
        cwd: repo.path, now: () => new Date(at), version: packageVersion, render: () => "card",
        checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
        policyBlob: async () => base, previousBase: async () => head, waitForRetry: async () => {},
        forge: {
          findPullRequests: async () => [pull(1), pull(2)], getPullRequest: async (number: number) => pull(number),
          latestRun: async () => run,
          downloadBundles: async () => {
            if (state === "refused") throw new Error("invalid bundle");
            if (state === "unavailable") return { total: 2, missing: 1, bundles: [bundle(head, base)] };
            return { total: 1, missing: 0, bundles: [bundle(head, base, state)] };
          },
          upsertCheckRun: async (request: { head: string; summary: string }) => { calls.push(request.head); summaries.push(request.summary); },
        },
        records: state === "lost-record" ? { ...memoryStore(), write: async () => false } :
          state === "lost-second" ? { ...memoryStore(), write: async (_snapshot, files) =>
            !Object.keys(files).some((name) => name.includes("/pr-2/")) } : memoryStore(),
      };
      const configured = state === "fallback" ? { ...deps, policy: async (ref: string) => { if (ref === base) throw new Error("policy"); return policy; } } : deps;
      const rows = await recordAll(event, configured, options);
      assert.equal(rows.length, 2, state);
      assert.ok(calls.every((sha) => sha === head));
      assert.notEqual(rows[0].card.evaluation_id, rows[1].card.evaluation_id);
      assert.equal(rows[0].card.items[0].result, expected, state);
      if (reason) assert.ok(rows[0].card.degraded.includes(reason), state);
      if (state === "lost-second") {
        assert.equal(rows[0].wrote, true);
        assert.equal(rows[1].wrote, false);
        assert.equal((await record(event, configured, options)).wrote, false);
      }
      if (state === "pass") {
        const card = rows[0].card;
        assert.equal(rows[0].conclusion, "success");
        assert.equal(rows[0].wrote, true);
        assert.equal(summaries.length, 1);
        assert.match(summaries[0], /Pull request #1[\s\S]*Pull request #2/);
        const evalInput = { repository, work: "pr-1", tested_commit: head, base,
          acceptance_digest: card.acceptance_digest, implemented: [{ id: "C-1", blessed_digest: "sha256:abc" }],
          policy_blob: base, tenet_version: options.version };
        assert.equal(card.evaluation_id, sha256(jcs(evalInput)).slice(0, 16));
        assert.equal(evaluationId(evalInput), card.evaluation_id);
        const editedOptions = { ...options, forge: { ...options.forge, getPullRequest: async () => ({ ...pull(1), body: "## Acceptance\n- missing an ID\n" }) } };
        const [edited] = await recordAll({ kind: "edited", repository, number: 1 }, deps, editedOptions);
        assert.notEqual(edited.card.evaluation_id, card.evaluation_id);
        assert.match(edited.card.degraded[0], /Acceptance item needs an ID/);
        const pushedOptions = { ...options, forge: { ...options.forge, findPullRequests: async () => [] } };
        const [pushed] = await recordAll(event, deps, pushedOptions);
        assert.deepEqual(pushed.card.items, []);
        assert.ok(pushed.card.rules.some((rule: { reason: string }) => rule.reason === "no acceptance items"));
      }
    }
  } finally { await repo.cleanup(); }
});

test("the configured test workflow matches a run by name or by its workflow file", async () => {
  const run = { workflow: "Tenet tests", path: ".github/workflows/tenet-tests.yml" };
  assert.equal(matchesWorkflow(run, "Tenet tests"), true);
  assert.equal(matchesWorkflow(run, ".github/workflows/tenet-tests.yml"), true);
  assert.equal(matchesWorkflow(run, "tenet-tests.yml"), true);
  assert.equal(matchesWorkflow(run, ".github/workflows/other.yml"), false);
  assert.equal(matchesWorkflow(run, "Other tests"), false);
  assert.equal(matchesWorkflow({ workflow: "Tenet tests" }, ".github/workflows/tenet-tests.yml"), false);
  assert.equal(matchesWorkflow({ workflow: ".github/workflows/tenet-tests.yml", path: ".github/workflows/x.yml" },
    ".github/workflows/tenet-tests.yml"), false);
  assert.equal(matchesWorkflow({ workflow: "tenet-tests.yml", path: ".github/workflows/x.yml" }, "tenet-tests.yml"), false);
  const parsed = workflowRun({ id: 7, run_attempt: 1, name: "Tenet tests", path: ".github/workflows/tenet-tests.yml@refs/heads/main",
    head_sha: "a".repeat(40), repository: { full_name: repository }, run_started_at: at });
  assert.equal(parsed.path, ".github/workflows/tenet-tests.yml");

  const head = "b".repeat(40);
  const row = (id: number, name: string, path: string) => ({ id, run_attempt: 1, name, path, head_sha: head,
    repository: { full_name: repository }, run_started_at: at });
  const adapter = new GitHubForge(repository, async (_method: string, resource: string) => {
    if (resource.includes("/actions/runs?")) return { status: 200, data: { workflow_runs: [
      row(1, "Other tests", ".github/workflows/other.yml"), row(2, "Tenet tests", ".github/workflows/tenet-tests.yml"),
      row(3, ".github/workflows/tenet-tests.yml", ".github/workflows/impostor.yml"),
    ] } };
    return assert.fail(resource);
  });
  assert.equal((await adapter.latestRun(head, ".github/workflows/tenet-tests.yml"))?.id, "2");
  assert.equal((await adapter.latestRun(head, "Tenet tests"))?.id, "2");
  assert.equal(await adapter.latestRun(head, ".github/workflows/missing.yml"), null);
});

test("recorder accepts bundles when the policy names the test workflow by file", async () => {
  const repo = await tmpRepo("verify-record-workflow-file");
  try {
    await repo.write("README.md", "baseline\n");
    repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
    const base = repo.git(["rev-parse", "HEAD"]).trim();
    await repo.write("test/retry.test.ts", 'test("[AB-1] retry once", () => {});\n');
    repo.git(["add", "."]); repo.git(["commit", "-qm", "head"]);
    const head = repo.git(["rev-parse", "HEAD"]).trim();
    const filePolicy = { ...policy, ci: { mode: "tenet-workflow", test_workflow: ".github/workflows/tenet-tests.yml" } };
    const deps = {
      ...emptyDeps,
      policy: async () => filePolicy,
      verifyLock: async () => {},
      touched: async () => [{ id: "C-1", why: "implements" as const }],
      deltas: async () => [],
      specification: async () => ({ blessed: true, requirements: [
        { id: "C-1", excerpt: "Retry once.", state: "blessed", recorded: "self", flags: [], blessed_digest: "sha256:abc" },
      ], blessings_changed: [] }),
    };
    for (const [path, expected] of [
      [".github/workflows/tenet-tests.yml", "passed"],
      [".github/workflows/other.yml", "not-run"],
    ] as const) {
      const run = { id: "42", attempt: 1, workflow: "Tenet tests", path, head, repository, startedAt: at };
      const pull = { number: 1, head, base, body };
      const options = {
        cwd: repo.path, now: () => new Date(at), version: packageVersion, render: () => "card",
        checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
        policyBlob: async () => base, previousBase: async () => head, waitForRetry: async () => {},
        forge: {
          findPullRequests: async () => [pull], getPullRequest: async () => pull,
          latestRun: async () => run,
          downloadBundles: async () => ({ total: 1, missing: 0, bundles: [bundle(head, base)] }),
          upsertCheckRun: async () => {},
        },
        records: memoryStore(),
      };
      const [row] = await recordAll({ kind: "workflow_run", repository, run, base }, deps, options);
      assert.equal(row.card.items[0].result, expected, `${path}: ${row.card.degraded.join("; ")}`);
      assert.equal(row.card.degraded.includes("not checked: bundle refused (TN-RECORD-BUNDLE)"), expected === "not-run", path);
    }
    const run = {
      id: "84", attempt: 2, workflow: "CI", path: ".github/workflows/ci.yml",
      head, repository, startedAt: at,
    };
    const historical = bundle(head, base);
    const model = JSON.parse(historical.files.get("bundle.json")!.toString());
    model.run = { ...model.run, id: run.id, attempt: run.attempt, workflow: run.workflow };
    historical.files.set("bundle.json", Buffer.from(JSON.stringify(model)));
    const pull = { number: 1, head, base, body };
    const [row] = await recordAll(
      { kind: "workflow_run", repository, run, base },
      { ...deps, policy: async () => policy },
      {
        cwd: repo.path, now: () => new Date(at), version: packageVersion, render: () => "card",
        workflow: "CI",
        checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
        policyBlob: async () => base, previousBase: async () => head, waitForRetry: async () => {},
        forge: {
          findPullRequests: async () => [pull], getPullRequest: async () => pull,
          latestRun: async () => run,
          downloadBundles: async () => ({ total: 1, missing: 0, bundles: [historical] }),
          upsertCheckRun: async () => {},
        },
        records: memoryStore(),
      },
    );
    assert.equal(row.card.items[0].result, "passed", row.card.degraded.join("; "));
    assert.equal(row.card.degraded.includes("not checked: bundle refused (TN-RECORD-BUNDLE)"), false);
  } finally { await repo.cleanup(); }
});

test("artifact redirect keeps the GitHub token on the API request only", async () => {
  const fake = fakeGitHub();
  const request = githubRequest("fixture-token", "https://api.example.invalid", async (url: URL, options: RequestInit) => {
    fake.request(options.method ?? "GET", url.href, options.headers);
    if (fake.requests.length === 1) return new Response(null, {
      status: 302, headers: { location: "https://artifacts.example.invalid/download" },
    });
    return new Response("fixture zip bytes");
  });
  const found = await request("GET", "/repos/fixture/checkout/actions/artifacts/2/zip");
  assert.equal(found.data.toString(), "fixture zip bytes");
  assert.equal(fake.requests[0].body.authorization, "Bearer fixture-token");
  assert.equal(fake.requests[1].body, undefined);
});

test("default-branch recorder finds the merge base from a depth-one checkout", async (t) => {
  const origin = await tmpRepo("recorder-shallow-origin");
  const checkout = await tmpRepo("recorder-shallow-runner");
  t.after(async () => {
    await checkout.cleanup();
    await origin.cleanup();
  });
  origin.git(["config", "uploadpack.allowFilter", "true"]);
  origin.git(["config", "uploadpack.allowAnySHA1InWant", "true"]);
  origin.git(["commit", "--allow-empty", "-qm", "base"]);
  const base = origin.git(["rev-parse", "HEAD"]).trim();
  await origin.write("README.md", "updated\n");
  origin.git(["add", "README.md"]);
  origin.git(["commit", "-qm", "head"]);
  const head = origin.git(["rev-parse", "HEAD"]).trim();
  checkout.git(["clone", "--depth=1", pathToFileURL(origin.path).href, "runner"]);
  const cwd = checkout.path + "/runner";
  assert.equal(checkout.git(["-C", cwd, "rev-parse", "--is-shallow-repository"]).trim(), "true");
  const run = { id: "42", attempt: 1, workflow: "Tenet tests", head, repository, startedAt: at };
  const result = await record({ kind: "workflow_run", repository, run, base }, {
    ...emptyDeps, policy: async () => policy, verifyLock: async () => {},
    specification: async () => ({ blessed: true, requirements: [], blessings_changed: [] }),
  }, {
    cwd, now: () => new Date(at), version: packageVersion, render: () => "card",
    policyBlob: async () => base, records: memoryStore(),
    forge: {
      findPullRequests: async () => [], getPullRequest: async () => assert.fail("no pull request"),
      latestRun: async () => run,
      downloadBundles: async () => ({ total: 1, missing: 0, bundles: [bundle(head, base)] }),
      upsertCheckRun: async ({ head: checked }) => { assert.equal(checked, head); },
    },
  });
  assert.equal(result.card.tested.commit, head);
  assert.equal(result.wrote, true);
});

async function recordFixture(t: import("node:test").TestContext, options: {
  before?: Record<string, string>; after: Record<string, string>;
  remove?: string[];
  xml?: string; level?: string; realSpecs?: boolean; bareDigest?: boolean; loseRecords?: boolean;
  publishCheck?: boolean; finalPrHead?: string;
  stalePrBase?: boolean;
  attempt?: number; bundleAttempts?: number[];
  bundleChange?: "repository" | "run" | "commit";
  jobReran?: (run: { id: string; attempt: number }, job: { job: string; index: number; attempt: number }) => Promise<boolean | null>;
  check?: import("../../src/verify/bundle.ts").VerifyDeps["check"];
}) {
  const repo = await tmpRepo("verify-regression");
  t.after(repo.cleanup);
  await repo.write("README.md", "verification fixture\n");
  await repo.write("tenet.yaml", [
    "standard: 0.1.0-alpha.0",
    "kit_path: kit",
    "specs:",
    "  id_prefix: R",
    "  documents: [{path: intent.md, level: L1}]",
    "checks: {unit: {run: npm test, report: junit}}",
    "",
  ].join("\n"));
  for (const [file, content] of Object.entries(options.before ?? {})) await repo.write(file, content);
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  let pushBase = base;
  if (options.stalePrBase) {
    await repo.write("intermediate.txt", "main moved\n");
    repo.git(["add", "-A"]);
    repo.git(["commit", "-qm", "intermediate main commit"]);
    pushBase = repo.git(["rev-parse", "HEAD"]).trim();
  }
  if (options.remove?.length) repo.git(["rm", "--", ...options.remove]);
  for (const [file, content] of Object.entries(options.after)) await repo.write(file, content);
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "test subject"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  const run = { id: "42", attempt: options.attempt ?? 1, workflow: "Tenet tests", head, repository, startedAt: at,
    ...(options.stalePrBase ? { event: "push", branch: "main", default_branch: "main" } : {}) };
  const pull = {
    number: 1,
    head: options.finalPrHead ?? head,
    base,
    body: body.replace("C-1", "R-1"),
    ...(options.finalPrHead ? { mergeCommit: head, mergedAt: "2026-12-12T00:00:00Z", mergedBy: "owner" } : {}),
  };
  const store = memoryStore();
  const order: string[] = [];
  const checkRuns: Array<{ summary: string; conclusion: string }> = [];
  const deps = {
    ...emptyDeps,
    ...(options.check ? { check: options.check } : {}),
    policy: async (ref: string, cwd: string) => ({ ...await loadPolicy({ ref, cwd }), level: options.level ?? "observe" }),
    verifyLock: async () => {},
    touched: async () => [{ id: "R-1", why: "implements" }],
    ...(options.realSpecs ? {
      parseDoc,
      sectionDigest: options.bareDigest ? (text: string) => sectionDigest(text).replace(/^sha256:/, "") : sectionDigest,
    } : {
      specification: async () => ({ blessed: true, requirements: [
        { id: "R-1", excerpt: "Retry once.", state: "blessed", recorded: "self", flags: [], blessed_digest: "sha256:abc" },
      ], blessings_changed: [] }),
    }),
  };
  const result = await record({ kind: "workflow_run", repository, run, pulls: [1],
    ...(options.stalePrBase ? { policyBase: head } : { base }) }, deps, {
    cwd: repo.path,
    now: () => new Date(at), version: packageVersion, render: renderCheckSummary,
    checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
    policyBlob: async () => base, waitForRetry: async () => {},
    signingKey: { key_id: "fixture-key", private_key: signingPair.privateKey },
    evidence: {
      read: async () => ({ tip: null, files: {} }),
      write: async () => true,
    },
    forge: {
      getPullRequest: async () => pull, findPullRequests: async () => [pull], latestRun: async () => run,
      downloadBundles: async () => ({ total: options.bundleAttempts?.length ?? 1, missing: 0,
        bundles: options.bundleChange ? [changedBundle(head, pushBase, options.bundleChange)] :
          (options.bundleAttempts ?? [1]).map((attempt) => bundle(head, pushBase, "pass", options.xml, attempt)) }),
      ...(options.jobReran ? { jobReran: options.jobReran } : {}),
      upsertCheckRun: async (request) => { order.push("publish"); checkRuns.push(request); },
    },
    records: {
      ...store,
      write: async (snapshot, files) => {
        order.push("record");
        return options.loseRecords ? false : store.write(snapshot, files);
      },
    },
    ...(options.publishCheck === false ? { publishCheck: false } : {}),
  });
  return { result, order, store, checkRuns, head };
}

test("A16: an older bundle is accepted only when the forge proves its job did not rerun", async (t) => {
  const accepted = await recordFixture(t, {
    after: { "test/retry.test.ts": 'test("[AB-1] retry once", () => {});\n' },
    attempt: 3, bundleAttempts: [1], jobReran: async (run, job) => {
      assert.deepEqual([run.id, run.attempt, job.job, job.index, job.attempt], ["42", 3, "test", 0, 1]);
      return false;
    },
  });
  assert.equal(accepted.result.card.items[0]?.result, "passed");
  assert.equal(accepted.result.wrote, true);
});

test("A16: rerun, unknown forge evidence and future attempts refuse older or foreign bundles", async (t) => {
  for (const [attempts, reran] of [
    [[1], true], [[1], null], [[1], undefined], [[4], false],
  ] as const) {
    const result = await recordFixture(t, {
      after: { "test/retry.test.ts": 'test("[AB-1] retry once", () => {});\n' },
      attempt: 3, bundleAttempts: [...attempts],
      ...(reran === undefined ? {} : { jobReran: async () => reran }),
    });
    assert.equal(result.result.card.items[0]?.result, "not-run");
    assert.ok(result.result.card.degraded.some((text) => text.includes("bundle refused")));
  }
});

test("a shard whose newest bundle is from a middle attempt is kept, and refused once it ran again", async (t) => {
  for (const [lastRun, expected] of [[2, "passed"], [3, "not-run"]] as const) {
    const { result } = await recordFixture(t, {
      after: { "test/retry.test.ts": 'test("[AB-1] retry once", () => {});\n' },
      attempt: 3, bundleAttempts: [1, 2], jobReran: async (_run, job) => job.attempt < lastRun,
    });
    assert.equal(result.card.items[0]?.result, expected);
  }
});

test("A16: a current bundle supersedes an old bundle when the same job reran", async (t) => {
  const result = await recordFixture(t, {
    after: { "test/retry.test.ts": 'test("[AB-1] retry once", () => {});\n' },
    attempt: 3, bundleAttempts: [1, 3], jobReran: async () => true,
  });
  assert.equal(result.result.card.items[0]?.result, "passed");
  assert.equal(result.result.wrote, true);
});

test("A16: old attempts still refuse another repository, run or commit", async (t) => {
  for (const change of ["repository", "run", "commit"] as const) {
    const result = await recordFixture(t, {
      after: { "test/retry.test.ts": 'test("[AB-1] retry once", () => {});\n' },
      attempt: 3, bundleChange: change, jobReran: async () => false,
    });
    assert.equal(result.result.card.items[0]?.result, "not-run", change);
    assert.ok(result.result.card.degraded.some((text) => text.includes("bundle refused")), change);
  }
});

test("A16: GitHub distinguishes copied jobs from jobs that actually ran again", async () => {
  const run = { id: "42", attempt: 3, workflow: "Tenet tests", head: "a".repeat(40), repository, startedAt: at };
  const job = (name: string, created: string, started: string, completed = started, steps: unknown[] = []) =>
    ({ name, created_at: created, started_at: started, completed_at: completed, steps, head_sha: run.head });
  const old = "2026-11-23T10:00:00Z", attempt2 = "2026-11-23T11:00:00Z", attempt3 = "2026-11-23T12:00:00Z";
  const adapter = new GitHubForge(repository, async (_method: string, resource: string) => {
    if (resource.includes("/attempts/2/jobs?")) return { status: 200, data: { jobs: [job("test", attempt2, old)] } };
    if (resource.includes("/attempts/3/jobs?")) return { status: 200, data: { jobs: [job("test", attempt3, attempt3)] } };
    return assert.fail(resource);
  });
  assert.equal(await adapter.jobReran(run, { job: "test", index: 0, attempt: 1 }), true);
  assert.equal(await adapter.jobReran({ ...run, attempt: 2 }, { job: "test", index: 0, attempt: 1 }), false);
  assert.equal(await adapter.jobReran(run, { job: "missing", index: 0, attempt: 1 }), null);
});

test("A16: GitHub refuses an ambiguous matrix even when upload timing points to a copied shard", async () => {
  const run = { id: "42", attempt: 3, workflow: "CI", head: "a".repeat(40), repository, startedAt: at };
  const old = "2026-11-23T10:00:00Z", end = "2026-11-23T11:00:00Z", attempt3 = "2026-11-23T12:00:00Z";
  const upload = "2026-11-23T10:30:00Z";
  const row = (name: string, created: string, started: string, completed: string, steps: unknown[] = []) =>
    ({ name, created_at: created, started_at: started, completed_at: completed, steps, head_sha: run.head });
  const adapter = new GitHubForge(repository, async (_method: string, resource: string) => {
    if (resource.includes("/attempts/1/jobs?")) return { status: 200, data: { jobs: [
      row("verify (windows-latest)", old, old, end),
      row("verify (ubuntu-latest)", old, old, end, [{ name: "Upload Tenet verification bundle", completed_at: upload }]),
    ] } };
    if (resource.includes("/attempts/2/jobs?")) return { status: 200, data: { jobs: [
      row("verify (windows-latest)", attempt3, old, end),
      row("verify (ubuntu-latest)", attempt3, old, end),
    ] } };
    if (resource.includes("/attempts/3/jobs?")) return { status: 200, data: { jobs: [
      row("verify (windows-latest)", attempt3, attempt3, attempt3),
      row("verify (ubuntu-latest)", attempt3, old, end),
    ] } };
    return assert.fail(resource);
  });
  assert.equal(await adapter.jobReran(run, { job: "verify", index: 0, attempt: 1 }, upload), null);
  assert.equal(await adapter.jobReran(run, { job: "verify", index: 0, attempt: 1 }), null);
});

test("A16: ambiguous matrix timing never attributes a rerun to a copied sibling", async () => {
  const run = { id: "42", attempt: 2, workflow: "CI", head: "a".repeat(40), repository, startedAt: at };
  const old = "2026-11-23T10:00:00Z", next = "2026-11-23T11:00:00Z";
  const row = (name: string, created: string, started: string, completed: string, steps: unknown[] = []) =>
    ({ name, created_at: created, started_at: started, completed_at: completed, steps, head_sha: run.head });
  for (const scenario of ["lag", "upload"] as const) {
    const ubuntuEnd = scenario === "lag" ? "2026-11-23T10:05:00Z" : "2026-11-23T10:15:00Z";
    const windowsEnd = "2026-11-23T10:15:00Z";
    const artifact = scenario === "lag" ? "2026-11-23T10:05:01Z" : "2026-11-23T10:09:50Z";
    const ubuntuSteps = scenario === "upload" ? [{ name: "Save proof", completed_at: "2026-11-23T10:09:49Z" }] : [];
    const windowsSteps = scenario === "upload" ? [{ name: "Upload artifact", completed_at: "2026-11-23T10:09:52Z" }] : [];
    const adapter = new GitHubForge(repository, async (_method: string, resource: string) => {
      if (resource.includes("/attempts/1/jobs?")) return { status: 200, data: { jobs: [
        row("test (ubuntu)", old, old, ubuntuEnd, ubuntuSteps),
        row("test (windows)", old, old, windowsEnd, windowsSteps),
      ] } };
      if (resource.includes("/attempts/2/jobs?")) return { status: 200, data: { jobs: [
        row("test (ubuntu)", next, next, next),
        row("test (windows)", next, old, windowsEnd),
      ] } };
      return assert.fail(resource);
    });
    assert.equal(await adapter.jobReran(run, { job: "test", index: 0, attempt: 1 }, artifact), null, scenario);
  }
});

test("A16: matrix copies may be reused only when every matching job was copied", async () => {
  const run = { id: "42", attempt: 2, workflow: "CI", head: "a".repeat(40), repository, startedAt: at };
  const old = "2026-11-23T10:00:00Z", next = "2026-11-23T11:00:00Z";
  const adapter = new GitHubForge(repository, async (_method: string, resource: string) => {
    if (resource.includes("/attempts/2/jobs?")) return { status: 200, data: { jobs: [
      { name: "test (ubuntu)", created_at: next, started_at: old },
      { name: "test (windows)", created_at: next, started_at: old },
    ] } };
    return assert.fail(resource);
  });
  assert.equal(await adapter.jobReran(run, { job: "test", index: 0, attempt: 1 }), false);
});

test("merged default-branch runs bind to the associated pull request without publishing a check", async (t) => {
  const { result, store, checkRuns, head } = await recordFixture(t, {
    after: { "test/retry.test.ts": "test('[R-1] retry once', () => {});\n" },
    finalPrHead: "f".repeat(40),
    publishCheck: false,
  });
  assert.equal(result.card.tested.head, head);
  assert.equal(checkRuns.length, 0);
  assert.ok(Object.keys(store.files).some((name) => name.startsWith("proof/pr-1/")));
  assert.ok(!Object.keys(store.files).some((name) => name.startsWith("proof/main/")));
});

test("merged push bundles use the push base when the PR base is older", async (t) => {
  const { result, store } = await recordFixture(t, {
    after: { "test/retry.test.ts": "test('[AB-1] retry once', () => {});\n" },
    finalPrHead: "f".repeat(40), stalePrBase: true, publishCheck: false,
  });
  assert.equal(result.conclusion, "success");
  assert.equal(result.wrote, true);
  assert.equal(result.card.items[0].result, "passed");
  assert.ok(Object.keys(store.files).some((name) => name.startsWith("proof/pr-1/")));
});

test("a setup-only PR replacement is noted without replacing the pinned command", async (t) => {
  const policy = [
    "standard: 0.1.0-alpha.0", "kit_path: kit", "specs:", "  id_prefix: R",
    "  documents: [{path: intent.md, level: L1}]",
    "checks: {unit: {setup: [npm ci], run: npm test, report: junit}}", "",
  ].join("\n");
  const { result } = await recordFixture(t, {
    after: { "tenet.yaml": policy, "test/retry.test.ts": "test('[R-1] retry once', () => {});\n" },
  });
  assert.ok(result.card.why.some(({ text }) => text === "check command changed for unit; runs base policy (takes effect after merge)"));
});

test("the signed recorder handles workflows present on only one side of the diff", async (t) => {
  const policy = "standard: ~0.1\nlevel: verify\nkit_path: kit\nspecs: {id_prefix: R, documents: [{path: intent.md, level: L1}]}\nchecks: {unit: {run: npm test, report: junit}}\nci: {mode: tenet-workflow, test_workflow: Tenet tests}\n";
  const added = ".github/workflows/unrelated.yml";
  const removed = ".github/workflows/named.yml";
  const after = { "test/retry.test.ts": 'test("[AB-1] retry once", () => {});\n' };

  await t.test("an unrelated addition keeps the successful proof", async (t) => {
    const { result } = await recordFixture(t, {
      level: "verify", before: { "tenet.yaml": policy },
      after: { ...after, [added]: "name: Unrelated\n" },
    });
    assert.equal(result.conclusion, "success");
    assert.equal(result.wrote, true);
    assert.deepEqual(result.card.protected, []);
  });

  await t.test("deleting the named producer still fails the protected check", async (t) => {
    const { result } = await recordFixture(t, {
      level: "verify", before: { "tenet.yaml": policy, [removed]: "name: Tenet tests\n" },
      remove: [removed], after,
    });
    assert.equal(result.conclusion, "failure");
    assert.equal(result.wrote, true);
    assert.deepEqual(result.card.protected, [removed]);
  });
});

test("the signed recorder keeps a citation mode cap advisory at verify", async (t) => {
  const fixture = {
    level: "verify",
    before: {
      "tenet.yaml": "standard: ~0.1\nlevel: verify\nkit_path: kit\nspecs: {id_prefix: R, documents: [{path: intent.md, level: L1}]}\nchecks: {unit: {run: npm test, report: junit}}\nrules: {budget: enforce}\n",
    },
    after: { "test/retry.test.ts": 'test("[AB-1] retry once", () => {});\n' },
  };
  const warnings = async (cwd: string) => {
    const policy = await loadPolicy({ cwd });
    const cap = policy.findings.filter(({ code }) => code === "TN-POLICY-ALPHA0-CAP");
    const citation = cap.find(({ rule }) => rule === "citations-valid");
    const budget = cap.find(({ rule }) => rule === "budget");
    assert.ok(citation);
    assert.ok(budget);
    return { citation, budget };
  };
  const advisory = await recordFixture(t, {
    ...fixture,
    check: async ({ cwd }) => {
      const { citation, budget } = await warnings(cwd);
      return { findings: [citation, budget] };
    },
  });
  assert.equal(advisory.result.conclusion, "success");
  assert.equal(advisory.result.wrote, true);
  assert.equal(advisory.checkRuns[0]?.conclusion, "success");
  assert.match(advisory.checkRuns[0]?.summary ?? "", /citations-valid rule is capped at advise/);
  assert.match(advisory.checkRuns[0]?.summary ?? "", /budget rule is capped at advise/);
  assert.equal(advisory.result.card.rules.some(({ rule }) => rule === "citations-valid"), false);
  assert.equal(advisory.result.card.rules.some(({ rule }) => rule === "budget"), false);

  const refusal = await recordFixture(t, {
    ...fixture,
    check: async ({ cwd }) => {
      const { citation, budget } = await warnings(cwd);
      return { findings: [
        citation,
        budget,
        { ...citation, code: "TN-CITE-FILE", severity: "error", message: "Citation file missing." },
        { ...budget, code: "TN-BUDGET", severity: "error", message: "Specification is over budget." },
      ] };
    },
  });
  assert.equal(refusal.result.conclusion, "failure");
  assert.equal(refusal.checkRuns[0]?.conclusion, "failure");
  assert.equal(refusal.result.card.rules.find(({ rule }) => rule === "citations-valid")?.reason, "Citation file missing.");
  assert.equal(refusal.result.card.rules.find(({ rule }) => rule === "budget")?.reason, "Specification is over budget.");
});

function blessing(names: { doc?: string; by: string }) {
  const copy = "- R-1 Retry once. {origin: asked}\n";
  const digest = sectionDigest(copy);
  return {
    "tenet/blessed/intent/requirements.md": copy,
    "tenet/intent.md": [
      "---",
      `tenet: {spec: 1, level: L1${names.doc ? `, doc: ${names.doc}` : ""}}`,
      `sections: {requirements: {state: blessed, blessed_digest: "${digest}", blessed_copy: tenet/blessed/intent/requirements.md, blessed_by: "${names.by}", recorded: self}}`,
      "---",
      "## Requirements",
      copy,
    ].join("\n"),
  };
}

test("r6 finding 1 uses a specification document ID and falls back to its path", async (t) => {
  for (const doc of ["intent", undefined]) {
    const { result } = await recordFixture(t, {
      before: blessing({ doc, by: "old owner" }), after: blessing({ doc, by: "new owner" }), realSpecs: true,
    });
    assert.deepEqual(result.card.blessings_changed, [{
      doc: doc ?? "tenet/intent.md", section: "requirements", blessed_by: "new owner", commit_author: "Tenet Test",
    }]);
  }
});

test("r6 finding 2 counts requirement-tagged declarations independently of acceptance tags", async (t) => {
  const { result } = await recordFixture(t, {
    before: { "test/retry.test.ts": 'test("[R-1] unit retry", () => {});\n' },
    after: { "test/retry.test.ts": 'test("[R-1] unit retry", () => {});\ntest("[AB-1] retry once", () => {});\n' },
    xml: '<testsuite><testcase name="[AB-1] retry once"/><testcase name="[R-1] unit retry"/></testsuite>',
  });
  assert.equal(result.card.items[0]?.result, "passed");
  assert.deepEqual(result.card.requirements[0]?.tests, { expected: 1, passed: 1, failed: 0, skipped: 0, not_run: 0 });
  const acceptanceOnly = await recordFixture(t, { after: { "test/retry.test.ts": 'test("[AB-1] retry once", () => {});\n' } });
  assert.deepEqual(acceptanceOnly.result.card.requirements[0]?.tests, { expected: 0, passed: 0, failed: 0, skipped: 0, not_run: 0 });
});

test("r6 finding 3 keeps the complete card before posting a bounded non-passing summary", async (t) => {
  const critical = "failure context ".repeat(4_100);
  for (const [level, conclusion] of [["observe", "neutral"], ["verify", "failure"], ["assure", "failure"]]) {
    const { result, order, store, checkRuns } = await recordFixture(t, {
      level, after: { "test/retry.test.ts": 'test("[AB-1] retry once", () => {});\n' },
      xml: `<testsuite><testcase name="${critical}[AB-1] retry once"><failure>fail</failure></testcase></testsuite>`,
    });
    assert.deepEqual(order, ["record", "publish"]);
    assert.equal(result.conclusion, conclusion);
    assert.equal(result.wrote, true);
    assert.equal(checkRuns[0]?.conclusion, conclusion);
    assert.ok(checkRuns[0].summary.length <= 60_000);
    assert.ok(checkRuns[0].summary.endsWith("\n… (truncated at 60,000 characters · full proof card in refs/tenet/records)"));
    const kept = JSON.parse(store.files[`proof/pr-1/${result.card.evaluation_id}/42-1.json`]);
    assert.ok(kept.items[0].first_failure.startsWith(critical));
    assert.ok(kept.degraded.includes("check summary exceeded 60,000 characters; full proof card in refs/tenet/records"));
  }
  const refused = await recordFixture(t, {
    loseRecords: true, level: "verify", after: { "test/retry.test.ts": 'test("[AB-1] retry once", () => {});\n' },
    xml: `<testsuite><testcase name="${critical}[AB-1] retry once"><failure>fail</failure></testcase></testsuite>`,
  });
  assert.equal(refused.result.conclusion, "failure");
  assert.equal(refused.result.wrote, false);
  assert.ok(refused.checkRuns[0].summary.endsWith("full proof card could not be kept)"));
});

test("r6 finding 4 compares blessed-copy digests with and without their algorithm prefix", async (t) => {
  const blessingFiles = blessing({ doc: "intent", by: "owner" });
  const accepted = await recordFixture(t, { after: blessingFiles, realSpecs: true, bareDigest: true });
  assert.equal(accepted.result.card.badge, "advisory");
  assert.equal(accepted.result.card.requirements[0]?.id, "R-1");
  const refused = await recordFixture(t, {
    after: { ...blessingFiles, "tenet/blessed/intent/requirements.md": "Changed copy\n" }, realSpecs: true, bareDigest: true,
  });
  assert.equal(refused.result.card.badge, "intent-not-yet-blessed");
  assert.deepEqual(refused.result.card.requirements, []);
});

test("an unmerged pull request close records nothing beyond its last evaluation", async () => {
  const untouched = <T extends object>(): T => new Proxy({} as T, {
    get(_target, name) { assert.fail(`Closed pull request accessed ${String(name)}`); },
  });
  const event = { kind: "pull_request", action: "closed", merged: false, repository, number: 7 } as const;
  assert.deepEqual(await recordAll(event, untouched(), untouched()), []);
});
