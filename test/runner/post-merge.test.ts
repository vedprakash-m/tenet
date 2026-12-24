import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { proposeReport, verifyPending, verifyPostMerge } from "../../runner/dist/post-merge.js";
import type { Adapter } from "../../runner/src/types.js";

const commit = "a".repeat(40);
const parent = "b".repeat(40);
const at = "2026-12-24T12:00:00Z";
const base = {
  repository: "example/repo", defaultBranch: "main", commit, firstParent: parent, at, policyRevision: "sha256:" + "c".repeat(64),
  integration: { commit, firstParent: parent, work: ["CP-9001"], testedCommit: commit, source: "signed",
    repository: "example/repo", defaultBranch: "main", evaluationId: "evaluation-1", trusted: true },
  work: [{ id: "CP-9001", builder: "builder-a", verifier: "verifier-a",
    claims: [{ id: "C1", class: "outcome" }], promises: [] }],
  changes: {}, evidence: [], receipts: [],
};
const fixtureWork = base.work[0];
assert.ok(fixtureWork);
const originalStateHome = process.env.TENET_POST_MERGE_HOME;
const stateHomeFor = (root: string) => path.join(path.dirname(root), path.basename(root) + "-state");

async function repository() {
  const root = await mkdtemp(path.join(tmpdir(), "tenet-post-merge-"));
  const home = stateHomeFor(root);
  await mkdir(home);
  process.env.TENET_POST_MERGE_HOME = home;
  execFileSync("git", ["init", "-q"], { cwd: root });
  return root;
}

async function cleanup(root: string) {
  const home = stateHomeFor(root);
  if (process.env.TENET_POST_MERGE_HOME === home) {
    if (originalStateHome === undefined) delete process.env.TENET_POST_MERGE_HOME;
    else process.env.TENET_POST_MERGE_HOME = originalStateHome;
  }
  await Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]);
}

function adapter(): Adapter & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    name: "command", capabilities: () => ({ headless: "declared", structured_output: "declared", usage: "none", cost: "none",
      path_restriction: "none", network_restriction: "none", tool_isolation: "none", cancel: "declared" }),
    installed: async () => true, version: async () => null,
    start: async (input: unknown) => { calls.push(input); return { run_id: "run-1", process_identity: {
      host: "fixture", boot_id: "fixture", pid: 1, started_at: at, command: "fixture",
    } }; },
    status: async () => ({ state: "done", exit_code: 0 }),
    cancel: async () => true,
    result: async () => ({ outputs: [], summary: { status: "recovered", citations: [] } }),
  };
}

test("[AB-8] post-merge runner writes a report and starts the configured adapter once", async () => {
  const root = await repository();
  try {
    const host = adapter();
    const input = async () => base;
    const first = await verifyPostMerge({ cwd: root, commit, now: () => new Date(at), input, adapter: host });
    assert.equal(first.dispatches.length, 1);
    assert.equal(first.reports.length, 1);
    assert.equal(host.calls.length, 1);
    const reportPath = first.reports[0];
    assert.ok(reportPath);
    const report = JSON.parse(await readFile(reportPath, "utf8"));
    assert.equal(report.status, "recovered");
    assert.equal(report.work, "CP-9001");
    const second = await verifyPostMerge({ cwd: root, commit, now: () => new Date(at), input, adapter: host });
    assert.equal(host.calls.length, 1);
    assert.equal(second.reports.length, 1);
    assert.match(second.next, /--propose/);
  } finally { await cleanup(root); }
});

test("[AB-9] post-merge runner does not re-launch an uncertain receipt", async () => {
  const root = await repository();
  try {
    const host = adapter();
    const input = async () => base;
    const first = await verifyPostMerge({ cwd: root, commit, now: () => new Date(at), input, adapter: host,
      afterClaim: async () => { throw new Error("interrupted before launch"); } });
    assert.equal(first.waiting[0]?.reason, "waiting-host");
    const second = await verifyPostMerge({ cwd: root, commit, now: () => new Date(at), input, adapter: host });
    assert.equal(host.calls.length, 0);
    assert.equal(second.waiting[0]?.reason, "waiting-host");
  } finally { await cleanup(root); }
});

test("[AB-10] post-merge runner abstains and quick work remains a report only", async () => {
  const root = await repository();
  try {
    const host = adapter();
    const same = { ...base, work: [{ ...fixtureWork, builder: "same", verifier: "same" }] };
    const abstained = await verifyPostMerge({ cwd: root, commit, now: () => new Date(at), input: async () => same, adapter: host });
    assert.equal(abstained.abstained[0]?.reason, "same-builder");
    assert.equal(host.calls.length, 0);
    const quick = { ...base, integration: { ...base.integration, work: ["pr-7"] },
      work: [{ ...fixtureWork, id: "pr-7" }] };
    await verifyPostMerge({ cwd: root, commit, now: () => new Date(at), input: async () => quick, adapter: host });
    const result = await verifyPostMerge({ cwd: root, commit, now: () => new Date(at), input: async () => quick,
      adapter: host, propose: true });
    assert.equal(result.reports.length, 1);
    assert.doesNotMatch(result.next, /--propose/);
  } finally { await cleanup(root); }
});

test("[AB-11] post-merge host receives no repository or signing credentials", async () => {
  const root = await repository();
  const old = { GITHUB_TOKEN: process.env.GITHUB_TOKEN, TENET_SIGNING_KEY: process.env.TENET_SIGNING_KEY,
    PROPOSE_TOKEN: process.env.PROPOSE_TOKEN, NPM_TOKEN: process.env.NPM_TOKEN };
  try {
    process.env.GITHUB_TOKEN = "dummy-repository";
    process.env.TENET_SIGNING_KEY = "dummy-signing";
    process.env.PROPOSE_TOKEN = "dummy-proposal";
    process.env.NPM_TOKEN = "dummy-publish";
    const host = adapter();
    await verifyPostMerge({ cwd: root, commit, now: () => new Date(at), input: async () => base, adapter: host });
    const launch = host.calls[0] as { environment: NodeJS.ProcessEnv };
    assert.equal(launch.environment.GITHUB_TOKEN, undefined);
    assert.equal(launch.environment.TENET_SIGNING_KEY, undefined);
    assert.equal(launch.environment.PROPOSE_TOKEN, undefined);
    assert.equal(launch.environment.NPM_TOKEN, undefined);
    assert.ok(Object.hasOwn(launch.environment, "GITHUB_TOKEN"));
    assert.ok(Object.hasOwn(launch.environment, "TENET_SIGNING_KEY"));
    assert.ok(Object.hasOwn(launch.environment, "PROPOSE_TOKEN"));
    assert.ok(Object.hasOwn(launch.environment, "NPM_TOKEN"));
  } finally {
    if (old.GITHUB_TOKEN === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = old.GITHUB_TOKEN;
    if (old.TENET_SIGNING_KEY === undefined) delete process.env.TENET_SIGNING_KEY; else process.env.TENET_SIGNING_KEY = old.TENET_SIGNING_KEY;
    if (old.PROPOSE_TOKEN === undefined) delete process.env.PROPOSE_TOKEN; else process.env.PROPOSE_TOKEN = old.PROPOSE_TOKEN;
    if (old.NPM_TOKEN === undefined) delete process.env.NPM_TOKEN; else process.env.NPM_TOKEN = old.NPM_TOKEN;
    await cleanup(root);
  }
});

test("[AB-9] two independent post-merge calls serialize before launch", async () => {
  const root = await repository();
  try {
    const host = adapter();
    let release = () => {};
    let claimed = () => {};
    const ready = new Promise<void>((resolve) => { claimed = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    const options = { cwd: root, commit, now: () => new Date(at), input: async () => base, adapter: host };
    const first = verifyPostMerge({ ...options, afterClaim: async () => { claimed(); await held; } });
    await ready;
    const second = await verifyPostMerge(options);
    assert.equal(second.waiting[0]?.reason, "waiting-host");
    assert.equal(host.calls.length, 0);
    release();
    await first;
    assert.equal(host.calls.length, 1);
  } finally { await cleanup(root); }
});

test("[AB-10] proposal is separate from host execution and quick work remains report-only", async () => {
  const root = await repository();
  try {
    const host = adapter();
    const options = { cwd: root, commit, now: () => new Date(at), input: async () => base, adapter: host };
    const before = await verifyPostMerge({ ...options, propose: true, proposeReport: async () => "fixture-pr" });
    assert.equal(host.calls.length, 0);
    assert.match(before.next, /without --propose/);
    await verifyPostMerge(options);
    const after = await verifyPostMerge({ ...options, propose: true, proposeReport: async () => "fixture-pr" });
    assert.equal(after.next, "fixture-pr");
    assert.equal(host.calls.length, 1);
  } finally { await cleanup(root); }
});

test("[AB-4] pending retries revisit a delayed recorder after the tip advances", async () => {
  const root = await repository();
  try {
    const host = adapter();
    let available = false;
    const input = async () => available ? base : { ...base, integration: undefined };
    const first = await verifyPostMerge({ cwd: root, commit, now: () => new Date(at), input, adapter: host });
    assert.equal(first.waiting[0]?.reason, "waiting-recorder");
    assert.equal(host.calls.length, 0);
    available = true;
    const pending = await verifyPending({ cwd: root, now: () => new Date(at), input, adapter: host });
    assert.deepEqual(pending.commits, [commit]);
    assert.equal(host.calls.length, 1);
  } finally { await cleanup(root); }
});

test("[AB-1] a real first-parent push without signed evidence waits", async () => {
  const root = await repository();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("symbolic-ref", "HEAD", "refs/heads/main");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "base");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "push");
    const merge = git("rev-parse", "HEAD");
    const result = await verifyPostMerge({ cwd: root, commit: merge, now: () => new Date(at) });
    assert.equal(result.waiting[0]?.reason, "waiting-recorder");
    assert.deepEqual(result.reports, []);
  } finally { await cleanup(root); }
});

test("[AB-1] runner CLI refuses a short merge selector", () => {
  assert.throws(() => execFileSync(process.execPath, ["runner/dist/cli.js", "verify", "--merge", "bad", "--json"],
    { cwd: path.resolve("."), encoding: "utf8" }), (error: { status: number; stdout: string }) => {
    assert.equal(error.status, 2);
    assert.equal(JSON.parse(error.stdout).errors[0].code, "TN-USAGE-RUNNER");
    return true;
  });
});

test("[AB-10] proposal writes only a report artifact and opens a draft PR", async () => {
  const root = await repository();
  try {
    const key = "d".repeat(64);
    const report = path.join(root, "report", key + ".json");
    await mkdir(path.dirname(report), { recursive: true });
    await writeFile(report, JSON.stringify({ key, status: "defeated", by: "verifier" }));
    const worktree = path.join(stateHomeFor(root), "worktrees", key + "-propose");
    await mkdir(worktree, { recursive: true });
    const calls: string[][] = [];
    const git = async (_cwd: string, args: string[]) => {
      calls.push(["git", ...args]);
      if (args[0] === "ls-tree") return { code: 0, stdout: "CP-9001-example\n", stderr: "" };
      if (args[0] === "branch") return { code: 0, stdout: "tenet/cp-9001-verifier\n", stderr: "" };
      if (args[0] === "diff") return { code: 1, stdout: "", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    };
    const gh = async (_cwd: string, args: string[]) => {
      calls.push(["gh", ...args]);
      return { code: 0, stdout: args[1] === "list" ? "[]" : "https://example.invalid/pull/1", stderr: "" };
    };
    const url = await proposeReport({ cwd: root, stateHome: stateHomeFor(root), work: "CP-9001", report, branch: "main", commit }, { git, gh });
    assert.equal(url, "https://example.invalid/pull/1");
    assert.ok(calls.some((args) => args[0] === "git" && args[1] === "push"));
    assert.ok(calls.some((args) => args[0] === "gh" && args[1] === "pr" && args[2] === "create"));
    const add = calls.find((args) => args[0] === "git" && args[1] === "add");
    assert.match(add?.at(-1) ?? "", /^tenet\/packets\/CP-9001-example\/evidence\/post-merge\//);
    assert.doesNotMatch(add?.at(-1) ?? "", /\/events\//);
  } finally { await cleanup(root); }
});
