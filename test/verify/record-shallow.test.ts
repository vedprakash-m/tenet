import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test, type TestContext } from "node:test";
import { sha256 } from "../../dist/core/hash.js";
import { loadPolicy } from "../../dist/policy/index.js";
import { decodeBundle } from "../../dist/verify/bundle.js";
import { recordAll } from "../../dist/verify/record.js";
import { GitRecords, type RecordsStore } from "../../dist/verify/records.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { emptyDeps } from "./build.ts";

const repository = "fixture/project";
const stamp = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, "Z");

/** A quick change merged on main, and a recorder checkout made as the kit's record job makes it: one commit deep. */
async function merged(t: TestContext, strategy: "merge" | "squash" = "merge") {
  const origin = await tmpRepo("shallow-origin");
  const holder = await tmpRepo("shallow-recorder");
  t.after(origin.cleanup);
  t.after(holder.cleanup);
  await origin.write("tenet.yaml", "standard: 0.1.0-alpha.0\npaths: {records: tenet}\nchecks: {unit: {run: npm test, report: junit}}\n");
  origin.git(["add", "."]);
  origin.git(["commit", "-qm", "policy"]);
  origin.git(["branch", "-M", "main"]);
  origin.git(["config", "uploadpack.allowAnySHA1InWant", "true"]);
  origin.git(["config", "uploadpack.allowFilter", "true"]);
  const base = origin.git(["rev-parse", "HEAD"]).trim();
  origin.git(["checkout", "-qb", "feature"]);
  await origin.write("test/quick.test.ts", 'test("[AB-2] The fixture passes", () => {});\n');
  origin.git(["add", "."]);
  origin.git(["commit", "-qm", "change"]);
  const head = origin.git(["rev-parse", "HEAD"]).trim();
  origin.git(["update-ref", "refs/pull/1/head", head]);
  origin.git(["checkout", "-q", "main"]);
  if (strategy === "squash") {
    origin.git(["merge", "-q", "--squash", "feature"]);
    origin.git(["commit", "-qm", "Change (#1)"]);
  } else {
    origin.git(["merge", "-q", "--no-ff", "-m", "Merge pull request #1", "feature"]);
  }
  origin.git(["branch", "-qD", "feature"]);
  const merge = origin.git(["rev-parse", "HEAD"]).trim();
  holder.git(["clone", "-q", "--depth", "1", "--branch", "main", pathToFileURL(origin.path).href, "checkout"]);
  const cwd = path.join(holder.path, "checkout");
  const git = (...args: string[]) => holder.git(["-C", cwd, ...args]).trim();
  git("config", "user.name", "Tenet Test");
  git("config", "user.email", "test@example.invalid");
  assert.equal(git("rev-parse", "--is-shallow-repository"), "true");

  const run = async (bundleBase = base, records: RecordsStore = new GitRecords(cwd)) => {
    const workflow = { id: "7", attempt: 1, workflow: "Tenet tests", repository, head: merge, branch: "main",
      default_branch: "main", event: "push", conclusion: "success", startedAt: stamp(new Date()) };
    const xml = Buffer.from('<testsuite><testcase name="[AB-2] The fixture passes"/></testsuite>');
    const bundle = decodeBundle(new Map([["bundle.json", Buffer.from(JSON.stringify({
      schema_version: 1, "x-repository": repository,
      run: { id: "7", attempt: 1, job: "verify", index: 0, workflow: workflow.workflow },
      tested: { commit: merge, head: merge, base: bundleBase, kind: "head" },
      checks: [{ name: "unit", exit_code: 0, outcome: "success", duration_ms: 1, report: "report.xml",
        report_sha256: sha256(xml), inputs: [] }],
    }))], ["report.xml", xml]]));
    const pull = { number: 1, title: "Change", body: "## Acceptance\n- [AB-2] The fixture passes",
      createdAt: stamp(new Date(Date.now() - 3_600_000)), mergedAt: stamp(new Date()), mergeCommit: merge, head, base,
      author: "agent-bot", lastEditedAt: null };
    const [result] = await recordAll({ kind: "workflow_run", repository, run: workflow, base: bundleBase, policyBase: base }, {
      ...emptyDeps, verifyLock: async () => {}, policy: async () => loadPolicy({ ref: base, cwd: origin.path }),
      specification: async () => ({ blessed: true, requirements: [], blessings_changed: [] }),
    }, {
      cwd, now: () => new Date(), version: "0.4.0", records, render: () => "",
      publishCheck: false, waitForRetry: async () => {},
      forge: {
        findPullRequests: async () => [pull], getPullRequest: async () => pull, latestRun: async () => workflow,
        downloadBundles: async () => ({ total: 1, missing: 0, bundles: [bundle] }),
        upsertCheckRun: async () => assert.fail("default branch run attempted to publish a check"),
      },
    } as never);
    const outcomes = () => {
      git("fetch", "-q", "--no-tags", "origin", "+refs/tenet/records:refs/tenet/records");
      const board = git("ls-tree", "--name-only", "refs/tenet/records", "board/board.json");
      return board ? JSON.parse(git("show", "refs/tenet/records:board/board.json")).work_outcomes
        .map((row: { work: string; endpoint: string }) => [row.work, row.endpoint]) : [];
    };
    return { why: result!.card.why.map(({ text }) => text), outcomes };
  };
  return { origin, git, run, base, head, merge };
}

for (const strategy of ["merge", "squash"] as const) {
  test(`a quick ${strategy} is counted from a one-commit-deep recorder checkout`, async (t) => {
    const change = await merged(t, strategy);
    const { why, outcomes } = await change.run();
    assert.deepEqual(outcomes(), [["pr-1", "integrated"]], JSON.stringify(why));
  });
}

test("a base that is not a first-parent ancestor is still refused after fetching history", async (t) => {
  const change = await merged(t);
  const { why, outcomes } = await change.run(change.head);
  assert.ok(why.some((text) => text.includes("TN-RECORD-BUNDLE")), JSON.stringify(why));
  assert.deepEqual(outcomes(), []);
});

test("a failed history fetch leaves the evaluation unavailable", async (t) => {
  const change = await merged(t);
  change.git("remote", "set-url", "origin", change.git("remote", "get-url", "origin") + "-gone");
  // Records are kept in memory so that only fetching history can fail.
  let files: Record<string, string> = {};
  const records: RecordsStore = {
    async read() { return { tip: "tip", files }; },
    async write(_snapshot, written) { files = { ...files, ...written }; return true; },
  };
  // The checkout cannot fetch either, so the run fails; nothing may be recorded as an outcome.
  await assert.rejects(change.run(change.base, records), /Could not read from remote repository/);
  assert.ok(!Object.keys(files).some((name) => name.startsWith("works/pr-1/")), Object.keys(files).join(" "));
});
