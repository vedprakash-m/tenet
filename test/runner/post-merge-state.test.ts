import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadPostMergeInput } from "../../runner/dist/post-merge-input.js";
import { verifyPending, verifyPostMerge } from "../../runner/dist/post-merge.js";
import type { Adapter } from "../../runner/src/types.js";

const commit = "a".repeat(40), parent = "b".repeat(40), at = "2026-12-24T12:00:00Z";
const input = { repository: "example/repo", defaultBranch: "main", commit, firstParent: parent, at,
  policyRevision: "sha256:" + "c".repeat(64),
  integration: { commit, firstParent: parent, work: ["CP-9001"], testedCommit: commit, source: "signed",
    repository: "example/repo", defaultBranch: "main", evaluationId: "evaluation-1", trusted: true },
  work: [{ id: "CP-9001", builder: "builder-a", verifier: "verifier-a", claims: [{ id: "C1", class: "outcome" }], promises: [] }],
  changes: {}, evidence: [], receipts: [] };

async function roots() {
  const root = await mkdtemp(path.join(tmpdir(), "tenet-post-merge-state-"));
  const checkout = path.join(root, "checkout"), home = path.join(root, "state");
  await mkdir(checkout); await mkdir(home);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: checkout });
  return { root, checkout, home };
}

function adapter(): Adapter & { calls: number } {
  let calls = 0;
  return { get calls() { return calls; }, name: "command",
    capabilities: () => ({ headless: "declared", structured_output: "declared", usage: "none", cost: "none",
      path_restriction: "none", network_restriction: "none", tool_isolation: "none", cancel: "declared" }),
    installed: async () => true, version: async () => null,
    start: async () => { calls += 1; return { run_id: "run-1", process_identity: { host: "fixture", boot_id: "fixture",
      pid: 1, started_at: at, command: "fixture" } }; },
    status: async () => ({ state: "done", exit_code: 0 }), cancel: async () => true,
    result: async () => ({ outputs: [], summary: { status: "recovered", citations: [] } }) };
}

test("[AB-16] post-merge state home is required and may not be in the checkout", async () => {
  const { root, checkout, home } = await roots();
  const prior = process.env.TENET_POST_MERGE_HOME;
  delete process.env.TENET_POST_MERGE_HOME;
  try {
    await assert.rejects(verifyPostMerge({ cwd: checkout, commit, input: async () => input, adapter: adapter() }),
      /state home/i);
    await assert.rejects(verifyPending({ cwd: checkout }), /state home/i);
    await assert.rejects(verifyPostMerge({ cwd: checkout, commit, stateHome: checkout, input: async () => input, adapter: adapter() }),
      /outside/i);
    await assert.rejects(verifyPostMerge({ cwd: checkout, commit, stateHome: path.join(checkout, "state"), input: async () => input,
      adapter: adapter() }), /outside/i);
    const nested = path.join(checkout, "nested");
    await mkdir(nested);
    await assert.rejects(verifyPostMerge({ cwd: nested, commit, stateHome: path.join(checkout, "state"), input: async () => input,
      adapter: adapter() }), /outside/i);
    await verifyPostMerge({ cwd: checkout, commit, stateHome: home, input: async () => input, adapter: adapter() });
  } finally {
    if (prior === undefined) delete process.env.TENET_POST_MERGE_HOME; else process.env.TENET_POST_MERGE_HOME = prior;
    await rm(root, { recursive: true, force: true });
  }
});

test("[AB-16] a missing state home inside the checkout is refused as inside, also through a link", async () => {
  const { root, checkout } = await roots();
  try {
    const link = path.join(root, "link");
    await symlink(checkout, link, "junction");
    await assert.rejects(verifyPostMerge({ cwd: checkout, commit, stateHome: path.join(link, "missing", "state"),
      input: async () => input, adapter: adapter() }), /outside the cleaned checkout/i);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("[AB-17] pending and receipts survive two cleaned fresh checkouts", async () => {
  const { root, checkout, home } = await roots();
  try {
    await writeFile(path.join(home, "runner.yaml"), "schema_version: 1\n");
    const host = adapter();
    let available = false;
    const read = async () => available ? input : { ...input, integration: undefined };
    execFileSync("git", ["clean", "-ffdx"], { cwd: checkout });
    await verifyPostMerge({ cwd: checkout, commit, stateHome: home, input: read, adapter: host });
    execFileSync("git", ["clean", "-ffdx"], { cwd: checkout });
    assert.equal(await readFile(path.join(home, "runner.yaml"), "utf8"), "schema_version: 1\n");
    const checkout2 = path.join(root, "checkout2");
    await mkdir(checkout2);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: checkout2 });
    execFileSync("git", ["clean", "-ffdx"], { cwd: checkout2 });
    available = true;
    const first = await verifyPending({ cwd: checkout2, stateHome: home, input: read, adapter: host });
    assert.equal(host.calls, 1);
    assert.equal(first.commits.length, 1);
    execFileSync("git", ["clean", "-ffdx"], { cwd: checkout2 });
    const second = await verifyPostMerge({ cwd: checkout2, commit, stateHome: home, input: read, adapter: host });
    assert.equal(host.calls, 1);
    assert.equal(second.reports.length, 1);
    assert.ok(second.reports[0]?.startsWith(await realpath(home)));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("[AB-18] a shallow clone names its missing parent instead of claiming integration", async () => {
  const { root, checkout } = await roots();
  const clone = path.join(root, "clone");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: checkout, encoding: "utf8" }).trim();
  try {
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "base");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "tip");
    const tip = git("rev-parse", "HEAD");
    execFileSync("git", ["clone", "-q", "--depth=1", "file:///" + checkout.replaceAll("\\", "/"), clone]);
    const loaded = await loadPostMergeInput(clone, tip, at);
    assert.equal(loaded.firstParent, "");
    assert.equal(loaded.history, "parent-missing");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("[AB-19] a side-branch ancestor is not a first-parent integration", async () => {
  const { root, checkout } = await roots();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: checkout, encoding: "utf8" }).trim();
  try {
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "base");
    git("checkout", "-qb", "side");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "side");
    const side = git("rev-parse", "HEAD");
    git("checkout", "-q", "main");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "main");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "merge", "--no-ff", "-qm", "merge", "side");
    const loaded = await loadPostMergeInput(checkout, side, at);
    assert.equal(loaded.history, "not-first-parent");
    assert.equal(loaded.integration, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("[AB-17] the external runner config is used after checkout cleaning", async () => {
  const { root, checkout, home } = await roots();
  try {
    const host = path.join(home, "host.cjs");
    const launches = path.join(home, "launches");
    await writeFile(host, `require("node:fs").appendFileSync(${JSON.stringify(launches)}, "1"); process.stdout.write(JSON.stringify({outputs:[],summary:{status:"recovered",citations:[]}}));`);
    await writeFile(path.join(home, "runner.yaml"), `schema_version: 1\ndefault_adapter: command\nadapters:\n  command:\n    argv: ${JSON.stringify([process.execPath, host, "{assignment}"])}\n`);
    const read = async () => input;
    await verifyPostMerge({ cwd: checkout, commit, stateHome: home, input: read });
    execFileSync("git", ["clean", "-ffdx"], { cwd: checkout });
    await verifyPostMerge({ cwd: checkout, commit, stateHome: home, input: read });
    assert.equal(await readFile(launches, "utf8"), "1");
  } finally { await rm(root, { recursive: true, force: true }); }
});
