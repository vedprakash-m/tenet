import type { TestContext } from "node:test";
import { tmpRepo } from "../../helpers/tmpRepo.ts";
import { buildVerify } from "../build.ts";

buildVerify();
const { recordAll } = await import("../../../dist/verify/record.js");
const { decodeBundle } = await import("../../../dist/verify/bundle.js");
const { sha256 } = await import("../../../dist/core/hash.js");

function memoryStore() {
  const files: Record<string, string> = {};
  let version = 0;
  return {
    read: async () => ({ tip: String(version), files: { ...files } }),
    write: async (snapshot: { tip: string }, changed: Record<string, string>) => {
      if (snapshot.tip !== String(version)) return false;
      Object.assign(files, changed);
      version += 1;
      return true;
    },
  };
}

export async function provenanceFixture(
  t: TestContext,
  mode: "wrong-run" | "partial-shards" | "fork",
) {
  const repo = await tmpRepo(mode);
  t.after(repo.cleanup);
  await repo.write("README.md", "baseline\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("src/example.ts", "export const value = 1;\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "head"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  const repository = "fixture/project";
  const run = {
    id: "42",
    attempt: 1,
    workflow: "Tenet tests",
    head,
    repository,
    startedAt: "2026-11-23T10:00:00Z",
  };
  const report = Buffer.from("<testsuite><testcase name=\"unmapped passing case\"/></testsuite>");
  const bundle = (wrongRun = false) => decodeBundle(new Map([
    ["bundle.json", Buffer.from(JSON.stringify({
      schema_version: 1,
      "x-repository": repository,
      run: { id: wrongRun ? "41" : run.id, attempt: 1, workflow: run.workflow, job: "test", index: 0 },
      tested: { commit: head, kind: "head", head, base },
      checks: [{
        name: "unit",
        exit_code: 0,
        outcome: "success",
        duration_ms: 1,
        report: "report.xml",
        report_sha256: sha256(report),
        inputs: [],
        "x-report-kind": "junit",
      }],
    }))],
    ["report.xml", report],
  ]));
  const pull = (number: number) => ({
    number,
    head,
    base,
    body: "## Acceptance\n- [AB-1] A checked behavior\n",
  });
  const policy = {
    level: "observe",
    specs: { id_prefix: "R" },
    checks: { unit: { run: "fixture", report: "junit" } },
  };
  const pulls = mode === "fork" ? [pull(1), pull(2)] : [pull(1)];
  const calls: string[] = [];
  const results = await recordAll(
    {
      kind: "workflow_run",
      repository,
      run,
      ...(mode === "fork" ? {} : { pulls: [1] }),
      base,
    },
    {
      check: async () => ({ findings: [], summary: { errors: 0, warnings: 0, advises: 0 } }),
      touched: async () => [],
      deltas: async () => [],
      policy: async () => policy as never,
      verifyLock: async () => {},
      specification: async () => ({ blessed: false, requirements: [], blessings_changed: [] }),
    },
    {
      cwd: repo.path,
      now: () => new Date("2026-11-23T10:00:00Z"),
      version: "0.2.0",
      render: () => "card",
      checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
      policyBlob: async () => base,
      waitForRetry: async () => {},
      forge: {
        getPullRequest: async (number: number) => pull(number),
        findPullRequests: async () => pulls,
        latestRun: async () => run,
        downloadBundles: async () => mode === "partial-shards"
          ? { total: 2, missing: 1, bundles: [bundle()] }
          : { total: 1, missing: 0, bundles: [bundle(mode === "wrong-run")] },
        upsertCheckRun: async ({ head: checked }: { head: string }) => { calls.push(checked); },
      },
      records: memoryStore(),
    },
  );
  return { results, head, calls };
}
