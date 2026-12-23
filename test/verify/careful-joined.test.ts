import assert from "node:assert/strict";
import { cp, readFile } from "node:fs/promises";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { run as runCli } from "../../dist/cli.js";
import { jcs, sha256 } from "../../dist/core/hash.js";
import { workCriteriaBinding } from "../../dist/sdk.js";
import { decodeBundle } from "../../dist/verify/bundle.js";
import { record, recordAll } from "../../dist/verify/record.js";
import { GitRecords, persistDecisionAnswer } from "../../dist/verify/records.js";
import { recordPinTests, workAssign, workResult } from "../../dist/work/assignments.js";
import { workMove } from "../../dist/work/records.js";
import { workNew } from "../../dist/work/operations.js";
import { report } from "../../scripts/announcement-gate.mjs";
import { fakeTty } from "../helpers/fakeTty.ts";
import { tmpRepo, type TemporaryRepository } from "../helpers/tmpRepo.ts";
import { emptyDeps } from "./build.ts";

const repository = "fixture/checkout";
const address = `https://github.com/${repository}.git`;
const stamp = (date = new Date()) => date.toISOString().replace(/\.\d{3}Z$/, "Z");
const spec = `---
tenet:
  spec: 1
  doc: prd
  level: L1
  version: "0.1"
  owner: owner
sections:
  greeting:
    state: blessed
---
## Greeting

- R-1 Greet the reader.
`;

function commit(repo: TemporaryRepository, message: string) {
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", message, "--allow-empty"]);
  return repo.git(["rev-parse", "HEAD"]).trim();
}

type Variant = { localOnly?: boolean; reject?: boolean; changedAfter?: boolean; squash?: boolean; voidBuilder?: boolean };

/** One careful change taken through the real commands, merged, and recorded. No role event is written by hand. */
async function carefulChange(t: TestContext, variant: Variant = {}) {
  const origin = await tmpRepo("joined-origin");
  t.after(origin.cleanup);
  origin.git(["config", "receive.denyCurrentBranch", "ignore"]);
  const repo = await tmpRepo("joined-work");
  t.after(repo.cleanup);
  await cp(path.resolve("kit"), path.join(repo.path, "kit"), { recursive: true });
  await repo.write("tenet.yaml", ["standard: 0.1.0-alpha.0", "kit_path: kit", "level: observe", "paths: {records: tenet}",
    "checks:", "  unit:", `    run: ${JSON.stringify("node --test --test-reporter=junit --test-reporter-destination=.tenet/reports/unit.xml")}`,
    "    report: junit", "    report_from: file", "owners: [{id: owner, name: Owner, forge_accounts: [ved]}]", ""].join("\n"));
  await repo.write(".gitignore", ".tenet/\n");
  await repo.write("tenet/specs/prd.md", spec);
  const base = commit(repo, "base");
  repo.git(["branch", "-M", "main"]);
  repo.git(["config", `url.${origin.path}.insteadOf`, address]);
  repo.git(["remote", "add", "origin", address]);
  repo.git(["push", "-q", "origin", "main"]);
  repo.git(["remote", "set-head", "origin", "main"]);

  const options = { cwd: repo.path };
  const created = await workNew({ ...options, title: "Greeting", type: "feature", workType: "feature", lane: "careful",
    base: "main" } as never, options);
  const work = (await import("node:fs/promises").then((fs) => fs.readdir(path.join(repo.path, "tenet/packets"))))[0]!.match(/^CP-[0-9A-Z]+/)![0];
  repo.git(["switch", "-q", created.result.branch]).toString();
  const folder = `tenet/packets/${(await import("node:fs/promises").then((fs) => fs.readdir(path.join(repo.path, "tenet/packets"))))
    .find((name) => name.startsWith(work))}`;
  await workMove(work, "define", "start defining", options);
  commit(repo, "packet");

  const step = async (name: string, files: Record<string, string>, extra: Record<string, unknown> = {}) => {
    const { assignment, digest } = (await workAssign(work, { step: name }, options)).result;
    const outputs: string[] = [];
    for (const [filename, text] of Object.entries(files)) {
      await repo.write(filename, text);
      outputs.push(`${filename}@sha256:${sha256(Buffer.from(text))}`);
    }
    await repo.write(".tenet/result.json", JSON.stringify({ work, step: name, attempt: assignment.attempt,
      assignment_digest: digest, outputs, proposed_events: [], ...extra }));
    return workResult(work, ".tenet/result.json", options);
  };

  await step("shape", {
    [`${folder}/definition.md`]: "---\nallowed_paths: [src/**, test/**]\n---\n# Definition\n\nImplements: R-1\n\n- [AB-1] returns a greeting\n",
    [`${folder}/criteria.json`]: JSON.stringify({ schema_version: 1, work, implements: ["R-1"], acceptance: [{ id: "AB-1",
      text: "returns a greeting", class: "behavior", methods: ["test"], pass_rule: "binary", test_ids: ["AB-1"] }] }) + "\n",
  });
  // The reviewer's record, as the runner writes it from the reviewer's findings.
  const binding = await workCriteriaBinding(work, options);
  await step("review", {}, { proposed_events: [{ type: "evidence.recorded", data: { kind: "review",
    subject: { kind: "definition", digest: "sha256:" + sha256(jcs({ definition: binding.definition_digest,
      criteria: binding.criteria_digest })) },
    claims: ["review-converged"], method: "review", result: "pass", producer: { source: "local" },
    payload: { round: 1, judge: "spec-reviewer", model_family: "unknown", status: "complete", findings: [],
      invalid: [], resolved: [], requires_human: false } } }] });
  const shown = commit(repo, "define");
  repo.git(["push", "-q", "origin", `HEAD:${created.result.branch}`]);

  const records = new GitRecords(repo.path);
  const fetchRecords = () => repo.git(["fetch", "-q", "--no-tags", "origin", "+refs/tenet/records:refs/tenet/records"]);
  if (variant.localOnly) {
    const events = `${folder}/events`;
    const names = await import("node:fs/promises").then((fs) => fs.readdir(path.join(repo.path, events)));
    const all = await Promise.all(names.map(async (name) => JSON.parse(await readFile(path.join(repo.path, events, name), "utf8"))));
    const heads = all.filter((event) => !all.some((other) => other.prev.includes(event.id))).map((event) => event.id);
    const digest = async (name: string) => "sha256:" + sha256(await readFile(path.join(repo.path, folder, name)));
    // A person's own approval, kept only on the branch.
    await repo.write(`${events}/7ZZZZZZZZZZZZZZZZZZZZZZZZZ.json`, JSON.stringify({ id: "7ZZZZZZZZZZZZZZZZZZZZZZZZZ",
      prev: heads, type: "decision.made", work, time: stamp(), by: "owner", data: { kind: "approve",
        name: "approve-definition", request: "local", option: "approve",
        definition_digest: await digest("definition.md"), criteria_digest: await digest("criteria.json") } }) + "\n");
  } else {
    const posted: string[] = [];
    const run = { id: "41", attempt: 1, workflow: "Tenet tests", head: shown, repository, startedAt: stamp() };
    const pull = { number: 1, head: shown, base, body: "", author: "agent-bot" };
    await record({ kind: "workflow_run", repository, run, base }, { ...emptyDeps, verifyLock: async () => {} }, {
      cwd: repo.path, now: () => new Date(), version: "0.4.0", render: () => "card", records,
      checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
      policyBlob: async () => base, previousBase: async () => base, waitForRetry: async () => {},
      forge: {
        findPullRequests: async () => [pull], getPullRequest: async () => pull, latestRun: async () => run,
        downloadBundles: async () => ({ total: 1, missing: 1, bundles: [] }), upsertCheckRun: async () => {},
        postDecisionRequest: async (_number: number, markdown: string) => {
          posted.push(markdown);
          return { visible_source_id: "1", presented_at: stamp() };
        },
      },
    } as never);
    assert.equal(posted.length, 1, "the recorder asked for approval");
    await persistDecisionAnswer({ pr: 1, current: { evaluation_id: /@([0-9a-f]{16})/.exec(posted[0]!)![1]!, commit: shown },
      store: records, event: { repository, source_id: "101", content_digest: "sha256:" + "1".repeat(64),
        created_at: stamp(), actor_login: "ved", kind: "issue_comment", body: "/tenet approve" } as never });
    fetchRecords();
  }

  const testFile = "test/greeting.test.js";
  const tests = async () => step("tests", { [testFile]:
    'const test = require("node:test");\ntest("[AB-1] returns a greeting", () => { require("../src/greet.js"); });\n' });
  const context = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  t.after(() => { if (context !== undefined) process.env.NODE_TEST_CONTEXT = context; });
  const written = await tests();
  // Without the shared approval the result is accepted, warns, and leaves no role record.
  assert.equal(written.findings.some((finding) => /verified outcome/.test(finding.message)), !!variant.localOnly,
    JSON.stringify(written.findings));
  const pinned = await recordPinTests(work, options);
  assert.deepEqual(pinned.findings.map((finding) => finding.message), []);
  await workMove(work, "build", "definition approved and tests pinned", options);
  await step("work", { "src/greet.js": "module.exports = () => 'hi';\n" });
  if (variant.voidBuilder) {
    const next = (await workAssign(work, { step: "work", attempt: 2 }, options)).result;
    repo.git(["update-ref", "-d", "refs/tenet/records"]);
    await repo.write(".tenet/result.json", JSON.stringify({ work, step: "work", attempt: next.assignment.attempt,
      assignment_digest: next.digest, outputs: [`src/greet.js@sha256:${sha256(Buffer.from("module.exports = () => 'hi';\n"))}`],
      proposed_events: [] }));
    const rebuilt = await workResult(work, ".tenet/result.json", options);
    assert.equal(rebuilt.result.accepted, true);
    assert.equal(rebuilt.result.events.length, 1);
    const event = JSON.parse(await readFile(path.join(repo.path, folder, "events", `${rebuilt.result.events[0]}.json`), "utf8"));
    assert.equal(event.data.kind, "careful-result-void");
    assert.equal(event.data.role, "builder");
    fetchRecords();
  }
  const judged = commit(repo, "build");
  const io = fakeTty();
  await runCli(["verify", "--run-checks", "--local", "--work", work], { cwd: repo.path, ...io, checkEnvironment: false });
  const tree = repo.git(["rev-parse", `${judged}^{tree}`]).trim();
  await step("inspect", {}, { "x-judge": { judged_commit: judged, judged_tree: tree,
    verdict: variant.reject ? "reject" : "accept",
    findings: variant.reject ? [{ code: "x", message: "wrong greeting", blocking: true }] : [] } });
  commit(repo, "judge receipt");
  if (variant.changedAfter) {
    await repo.write("src/greet.js", "module.exports = () => 'changed';\n");
    commit(repo, "after judging");
  }
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["push", "-q", "origin", `HEAD:${created.result.branch}`, "HEAD:refs/pull/1/head"]);
  repo.git(["switch", "-q", "main"]);
  if (variant.squash) {
    repo.git(["merge", "--squash", "-q", head]);
    repo.git(["commit", "-qm", "Greeting (#1)"]);
  } else {
    repo.git(["merge", "--no-ff", "-q", "-m", "Merge pull request #1 from fixture/greeting", head]);
  }
  const merge = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["push", "-q", "origin", "main"]);
  if (variant.squash) repo.git(["push", "-q", "origin", "--delete", created.result.branch]);

  /** The default-branch recorder, in `checkout`. */
  const recorder = async (checkout: TemporaryRepository, ownCheckout = false) => {
    const run = { id: "43", attempt: 1, workflow: "Tenet tests", head: merge, repository, branch: "main",
      default_branch: "main", event: "push", conclusion: "success", startedAt: stamp() };
    const xml = Buffer.from('<testsuite><testcase name="[AB-1] returns a greeting"/></testsuite>');
    const bundle = decodeBundle(new Map([["bundle.json", Buffer.from(JSON.stringify({
      schema_version: 1, "x-repository": repository,
      run: { id: "43", attempt: 1, job: "verify", index: 0, workflow: run.workflow },
      tested: { commit: merge, head: merge, base, kind: "head" },
      checks: [{ name: "unit", exit_code: 0, outcome: "success", duration_ms: 1, report: "report.xml",
        report_sha256: sha256(xml), inputs: [] }],
    }))], ["report.xml", xml]]));
    const pull = { number: 1, title: "Greeting", body: "", createdAt: stamp(new Date(Date.now() - 3_600_000)),
      updatedAt: stamp(), mergedAt: stamp(), mergeCommit: merge, head, base, author: "agent-bot", lastEditedAt: null };
    const store = new GitRecords(checkout.path);
    const [result] = await recordAll({ kind: "workflow_run", repository, run, base, policyBase: base }, {
      ...emptyDeps, verifyLock: async () => {},
      specification: async () => ({ blessed: true, requirements: [], blessings_changed: [] }),
    }, {
      cwd: checkout.path, now: () => new Date(), version: "0.4.0", records: store, render: () => "", publishCheck: false,
      waitForRetry: async () => {},
      // Without this the recorder makes its own checkout, fetching what it needs from origin.
      ...(ownCheckout ? {} : { checkout: async () => ({ cwd: checkout.path, stale: false, close: async () => {} }) }),
      forge: {
        findPullRequests: async () => [pull], getPullRequest: async () => pull, latestRun: async () => run,
        downloadBundles: async () => ({ total: 1, missing: 0, bundles: [bundle] }),
        upsertCheckRun: async () => assert.fail("default branch run attempted to publish a check"),
      },
    } as never);
    checkout.git(["fetch", "-q", "--no-tags", "origin", "+refs/tenet/records:refs/tenet/records"]);
    const board = JSON.parse(checkout.git(["show", "refs/tenet/records:board/board.json"]));
    const gate = report(checkout.path, "main", "refs/tenet/records", stamp(new Date(Date.now() + 1000)), 1);
    return { row: board.work_outcomes?.[0], why: result!.card.why, gate };
  };
  return { repo, origin, recorder, merge, head, shown, base };
}

test("a careful change through the real commands is recorded as one unsigned integrated outcome", async (t) => {
  const change = await carefulChange(t);
  const { row, why, gate } = await change.recorder(change.repo);
  assert.deepEqual(row?.claims, { all_satisfied: true, unsatisfied: [] }, JSON.stringify([why, row]));
  assert.equal(row.lane, "careful");
  assert.equal(row.signed, false);
  assert.equal(gate.counts.verified, 1);
  assert.equal(gate.counts.unsigned, 1);
});

test("CP73-VOID: a real builder rebuild without shared approval cannot fall back to its older success", async (t) => {
  const change = await carefulChange(t, { voidBuilder: true });
  const { row, why, gate } = await change.recorder(change.repo);
  assert.equal(row?.endpoint, "implemented-unverified", JSON.stringify([why, row]));
  assert.ok(row.claims.unsatisfied.includes("careful-result-unproven"), JSON.stringify(row.claims));
  assert.equal(gate.counts.verified, 0);
});

test("a squash merge with the branch deleted is still recorded from a fresh shallow clone", async (t) => {
  const change = await carefulChange(t, { squash: true });
  const clone = await tmpRepo("joined-recorder");
  t.after(clone.cleanup);
  const at = path.join(clone.path, "checkout");
  clone.git(["clone", "-q", "--no-local", "--depth", "1", "--branch", "main", change.origin.path, at]);
  const git = (args: string[]) => clone.git(["-C", at, ...args]);
  for (const commitId of [change.head, change.shown]) {
    assert.throws(() => git(["cat-file", "-e", `${commitId}^{commit}`]), "the clone starts without the branch's commits");
  }
  const { row, why, gate } = await change.recorder({ ...clone, path: at, git } as TemporaryRepository, true);
  assert.deepEqual(row?.claims, { all_satisfied: true, unsatisfied: [] }, JSON.stringify([why, row]));
  assert.equal(gate.counts.verified, 1);
});

for (const [name, variant, expected] of [
  ["a local approval only", { localOnly: true }, ["definition-approval-unproven", "careful-result-unproven"]],
  ["a rejecting judge", { reject: true }, ["judge-not-accepted"]],
  ["a file changed after judging", { changedAfter: true }, ["judged-tree-changed"]],
] as const) {
  test(`no counted outcome with ${name}`, async (t) => {
    const change = await carefulChange(t, variant);
    const { row, why, gate } = await change.recorder(change.repo);
    assert.equal(row?.endpoint, "implemented-unverified", JSON.stringify([why, row]));
    for (const reason of expected) assert.ok(row.claims.unsatisfied.includes(reason), JSON.stringify(row.claims));
    assert.equal(gate.counts.verified, 0);
  });
}
