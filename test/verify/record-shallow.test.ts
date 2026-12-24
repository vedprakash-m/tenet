import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
async function merged(t: TestContext, strategy: "merge" | "squash" | "rebase" = "merge",
  options: { advanced?: boolean; complete?: boolean; longer?: number; batch?: number } = {}) {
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
  // An older two parent merge: its side branch is no part of the change under test.
  origin.git(["checkout", "-qb", "older"]);
  await origin.write("older.txt", "older\n");
  origin.git(["add", "."]);
  origin.git(["commit", "-qm", "older side"]);
  const side = origin.git(["rev-parse", "HEAD"]).trim();
  origin.git(["checkout", "-q", "main"]);
  origin.git(["merge", "-q", "--no-ff", "-m", "older merge", "older"]);
  origin.git(["branch", "-qD", "older"]);
  origin.git(["commit", "-qm", "before", "--allow-empty"]);
  const forked = origin.git(["rev-parse", "HEAD"]).trim();
  origin.git(["checkout", "-qb", "feature"]);
  await origin.write("test/quick.test.ts", 'test("[AB-2] The fixture passes", () => {});\n');
  origin.git(["add", "."]);
  origin.git(["commit", "-qm", "change"]);
  if (strategy === "rebase") {
    for (const part of ["two", "three"]) {
      await origin.write(`src/${part}.txt`, part + "\n");
      origin.git(["add", "."]);
      origin.git(["commit", "-qm", part]);
    }
  }
  const empty = (count = 0, name = "") => {
    for (let index = 0; index < count; index += 1) origin.git(["commit", "-qm", `${name} ${index}`, "--allow-empty"]);
  };
  empty(options.longer, "more of the change");
  const head = origin.git(["rev-parse", "HEAD"]).trim();
  origin.git(["update-ref", "refs/pull/1/head", head]);
  origin.git(["checkout", "-q", "main"]);
  if (options.advanced) {
    await origin.write("other.txt", "other\n");
    origin.git(["add", "."]);
    origin.git(["commit", "-qm", "main moved on"]);
  }
  // Earlier commits of the same push: the base the tests ran against stays behind them.
  empty(options.batch, "earlier in the push");
  const base = options.advanced ? origin.git(["rev-parse", "HEAD"]).trim() : forked;
  if (strategy === "squash") {
    origin.git(["merge", "-q", "--squash", "feature"]);
    origin.git(["commit", "-qm", "Change (#1)"]);
  } else if (strategy === "rebase") {
    origin.git(["cherry-pick", "--allow-empty", `${forked}..${head}`]);
  } else {
    origin.git(["merge", "-q", "--no-ff", "-m", "Merge pull request #1", "feature"]);
  }
  origin.git(["branch", "-qD", "feature"]);
  const merge = origin.git(["rev-parse", "HEAD"]).trim();
  holder.git(["clone", "-q", ...options.complete ? [] : ["--depth", "1"], "--branch", "main",
    pathToFileURL(origin.path).href, "checkout"]);
  const cwd = path.join(holder.path, "checkout");
  const git = (...args: string[]) => holder.git(["-C", cwd, ...args]).trim();
  git("config", "user.name", "Tenet Test");
  git("config", "user.email", "test@example.invalid");
  assert.equal(git("rev-parse", "--is-shallow-repository"), String(!options.complete));
  /** Every Git command of one call, as Git itself traced them. */
  const traced = async <T>(work: () => Promise<T>) => {
    const log = path.join(holder.path, "trace.log");
    process.env.GIT_TRACE = log;
    try { return { result: await work(), commands: await readFile(log, "utf8") }; }
    finally { delete process.env.GIT_TRACE; }
  };

  const run = async (bundleBase = base, records: RecordsStore = new GitRecords(cwd), ownCheckout = true) => {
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
      ...(ownCheckout ? {} : { checkout: async () => ({ cwd, stale: false, close: async () => {} }) }),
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
    return { why: result!.card.why.map(({ text }) => text), degraded: result!.card.degraded, outcomes };
  };
  // Listing what is stored asks for nothing; naming a missing commit in a partial clone would fetch it.
  const has = (id: string) => git("cat-file", "--batch-all-objects", "--batch-check=%(objectname)").split("\n").includes(id);
  return { origin, git, run, traced, has, side, base, head, merge };
}

for (const strategy of ["merge", "squash", "rebase"] as const) {
  test(`a quick ${strategy} is counted from a one-commit-deep recorder checkout`, async (t) => {
    const change = await merged(t, strategy);
    const { result, commands } = await change.traced(() => change.run());
    assert.deepEqual(result.outcomes(), [["pr-1", "integrated"]], JSON.stringify(result.why));
    assert.ok(!commands.includes("--unshallow"), "nothing reads the whole history");
    // The rebased history here is shorter than the second fetch, so only these two stay shallow.
    if (strategy !== "rebase") {
      assert.equal(change.git("rev-parse", "--is-shallow-repository"), "true");
      assert.ok(!commands.includes("--depth=101"));
      assert.ok(!change.has(change.side), "an older merge's side parent is not fetched");
    }
  });
}

test("a merge made after main moved on is counted without reading the whole history", async (t) => {
  const change = await merged(t, "merge", { advanced: true });
  const { result, commands } = await change.traced(() => change.run());
  assert.deepEqual(result.outcomes(), [["pr-1", "integrated"]], JSON.stringify(result.why));
  assert.ok(!commands.includes("--unshallow"));
});

for (const [name, shape] of [
  ["a pull request of 103 commits", { longer: 102 }],
  ["a push whose base is 104 commits back", { batch: 104 }],
] as const) {
  test(`${name} is still counted from a one-commit-deep recorder checkout`, async (t) => {
    const change = await merged(t, "merge", shape);
    const { result, commands } = await change.traced(() => change.run());
    assert.deepEqual(result.outcomes(), [["pr-1", "integrated"]], JSON.stringify(result.why));
    assert.ok(commands.includes("--depth=101"), "the bounded steps come first");
    assert.ok(commands.includes("--unshallow"));
  });
}

test("a complete checkout fetches no history", async (t) => {
  const change = await merged(t, "merge", { complete: true });
  const { result, commands } = await change.traced(() => change.run());
  assert.deepEqual(result.outcomes(), [["pr-1", "integrated"]], JSON.stringify(result.why));
  assert.ok(!/--depth=|--unshallow/.test(commands));
});

test("a base that is not a first-parent ancestor is still refused after fetching history", async (t) => {
  const change = await merged(t);
  const { why, outcomes } = await change.run(change.head);
  assert.ok(why.some((text) => text.includes("TN-RECORD-BUNDLE")), JSON.stringify(why));
  assert.deepEqual(outcomes(), []);
});

for (const ownCheckout of [false, true]) {
  test(`a failed history fetch names the step${ownCheckout ? " with the recorder's own checkout" : ""}`, async (t) => {
    const change = await merged(t);
    // The base is here, but nothing connects it to the one-commit-deep head.
    change.git("fetch", "-q", "--no-tags", "--depth", "1", "origin", change.base);
    change.git("remote", "set-url", "origin", change.git("remote", "get-url", "origin") + "-gone");
    // Records are kept in memory so that only fetching history can fail.
    let files: Record<string, string> = {};
    const records: RecordsStore = {
      async read() { return { tip: "tip", files }; },
      async write(_snapshot, written) { files = { ...files, ...written }; return true; },
    };
    const { why, degraded } = await change.run(change.base, records, ownCheckout);
    for (const lines of [why, degraded]) {
      assert.ok(lines.some((text) => /history of the merged change could not be fetched.*re-run the recorder job/.test(text)),
        JSON.stringify(lines));
      assert.ok(!lines.some((text) => /fatal:|TN-RECORD-BUNDLE/.test(text)), JSON.stringify(lines));
    }
    assert.ok(!Object.keys(files).some((name) => name.startsWith("works/pr-1/")), Object.keys(files).join(" "));
  });
}
