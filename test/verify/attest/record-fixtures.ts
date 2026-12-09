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

export async function provenanceFixture(
  t: TestContext,
  mode: "wrong-run" | "partial-shards" | "fork" | "sealed" | "merge-group",
  options: {
    level?: "observe" | "verify";
    attempts?: number[];
    signingKey?: { key_id: string; private_key: import("node:crypto").KeyObject };
    evidence?: ReturnType<typeof memoryStore>;
    candidateRevision?: string;
    lockFailure?: boolean;
    memberWork?: string[];
    acceptanceBodies?: Record<number, string>;
    omitCandidateRef?: boolean;
    candidateMetadataMismatch?: boolean;
    forceCandidateMetadata?: boolean;
    candidateKindHead?: boolean;
    omitEventBase?: boolean;
    missingBundles?: boolean;
    checkedOutPolicyBase?: boolean;
    candidateId?: string;
  } = {},
) {
  const repo = await tmpRepo(mode);
  t.after(repo.cleanup);
  await repo.write("README.md", "baseline\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("test/behavior.test.ts", [
    'test("[AB-1] A checked behavior", () => {});',
    ...(options.memberWork ? ['test("[AB-2] Another checked behavior", () => {});'] : []),
    "",
  ].join("\n"));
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
  const report = Buffer.from(
    `<testsuite><testcase name="[AB-1] A checked behavior"/>${options.memberWork?.length
      ? '<testcase name="[AB-2] Another checked behavior"/>'
      : ""}</testsuite>`,
  );
  const bundle = (wrongRun = false, attempt = 1, index = 0, candidateId = "candidate-1") => decodeBundle(new Map([
    ["bundle.json", Buffer.from(JSON.stringify({
      schema_version: 1,
      "x-repository": repository,
      run: { id: wrongRun ? "41" : run.id, attempt, workflow: run.workflow, job: "test", index },
      tested: {
        commit: head,
        kind: mode === "merge-group" && !options.candidateKindHead ? "merge-candidate" : "head",
        head,
        ...(options.omitEventBase ? {} : { base }),
      },
      ...(mode === "merge-group" || options.forceCandidateMetadata ? {
        "x-candidate-id": candidateId,
        ...(!options.omitCandidateRef ? {
          "x-candidate-ref": "refs/heads/gh-readonly-queue/main/pr-7",
        } : {}),
        "x-member-work": options.memberWork ?? ["pr-7"],
      } : {}),
      checks: [{
        name: "unit",
        exit_code: 0,
        outcome: mode === "sealed" ? "inconclusive" : "success",
        duration_ms: 1,
        report: "report.xml",
        report_sha256: sha256(report),
        inputs: [],
        "x-report-kind": "junit",
        ...(mode === "sealed" ? { "x-sealed-dirty": true, "x-sealed-error": "TN-SEALED-DIRTY" } : {}),
      }],
    }))],
    ["report.xml", report],
  ]));
  const pull = (number: number) => ({
    number,
    head,
    base,
    body: options.acceptanceBodies?.[number] ??
      "## Acceptance\n- [AB-1] A checked behavior\n",
  });
  const policy = {
    level: options.level ?? "observe",
    specs: { id_prefix: "R" },
    checks: { unit: { run: "fixture", report: "junit" } },
  };
  const pulls = mode === "fork" ? [pull(1), pull(2)] : mode === "merge-group" ? [] : [pull(1)];
  const calls: string[] = [];
  const published: Array<{ head: string; conclusion: string }> = [];
  const policyRefs: string[] = [];
  let memberFetches = 0;
  const records = memoryStore();
  const results = [];
  for (const attempt of options.attempts ?? [1]) {
    const attemptedRun = { ...run, attempt };
    results.push(...await recordAll(
    {
      kind: "workflow_run",
      repository,
      run: attemptedRun,
      ...(mode === "fork" || mode === "merge-group" ? {} : { pulls: [1] }),
      ...(options.omitEventBase ? {} : { base }),
      ...(options.checkedOutPolicyBase ? { policyBase: head } : {}),
    },
    {
      check: async () => ({ findings: [], summary: { errors: 0, warnings: 0, advises: 0 } }),
      touched: async () => [],
      deltas: async () => [],
      policy: async (ref: string) => {
        policyRefs.push(ref);
        return policy as never;
      },
      verifyLock: async () => {
        if (options.lockFailure) throw new Error("invalid lock");
      },
      specification: async () => ({ blessed: false, requirements: [], blessings_changed: [] }),
    },
    {
      cwd: repo.path,
      now: () => new Date("2026-11-23T10:00:00Z"),
      version: "0.2.0",
      render: () => "card",
      checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
      policyBlob: async () => base,
      ...(options.lockFailure ? { previousBase: async () => { throw new Error("no parent"); } } : {}),
      waitForRetry: async () => {},
      forge: {
        getPullRequest: async (number: number) => {
          memberFetches += 1;
          return pull(number);
        },
        findPullRequests: async () => pulls,
        latestRun: async () => attemptedRun,
        downloadBundles: async () => mode === "partial-shards"
          ? { total: 2, missing: 1, bundles: [bundle(false, attempt)] }
          : options.missingBundles
            ? { total: 2, missing: 2, bundles: [] }
          : options.candidateMetadataMismatch
            ? {
              total: 2,
              missing: 0,
              bundles: [bundle(false, attempt), bundle(false, attempt, 1, "candidate-2")],
            }
            : { total: 1, missing: 0, bundles: [bundle(
              mode === "wrong-run",
              attempt,
              0,
              options.candidateId ?? "candidate-1",
            )] },
        upsertCheckRun: async ({ head: checked, conclusion }: { head: string; conclusion: string }) => {
          calls.push(checked);
          published.push({ head: checked, conclusion });
        },
      },
      records,
      ...(options.signingKey ? { signingKey: options.signingKey } : {}),
      ...(options.evidence ? { evidence: options.evidence } : {}),
      ...(mode === "merge-group" ? {
        currentCandidateRevision: async () => options.candidateRevision ?? head,
      } : {}),
    },
    ));
  }
  return { results, head, base, calls, published, policyRefs, memberFetches, records: records.files };
}
