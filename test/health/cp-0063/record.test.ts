import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { jcs, sha256 } from "../../../dist/core/hash.js";
import { renderCheckSummary } from "../../../dist/verify/card.js";
import { decodeBundle } from "../../../dist/verify/bundle.js";
import { healthScopeDigest } from "../../../dist/verify/health.js";
import { healthBasisDigest, overlayPath } from "../../../dist/verify/health-tighten.js";
import { record } from "../../../dist/verify/record.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

type Change = "unrelated" | "floor" | "records-unavailable" | "policy-unavailable" | "replaced" | "target-moved";
const at = "2026-12-08T12:00:00Z";
const fixture = JSON.parse(readFileSync("pkg/conformance/health/p08-native-enforce/input.json", "utf8"));

async function candidate(t: TestContext, change: Change) {
  const repo = await tmpRepo("cp0063-record");
  t.after(repo.cleanup);
  const policy = structuredClone(fixture.policy);
  policy.level = "observe";
  policy.specs = { id_prefix: "R" };
  policy.checks.unit = { run: "fixture", report: "junit" };
  const indicator = policy.health.indicators["payment-health"];
  const scope = healthScopeDigest(indicator, { ...policy.areas.payments, source: "tenet.yaml" });
  const report = JSON.parse(readFileSync("pkg/conformance/health/n26-one-line-regression/report.json", "utf8"));
  report.scope_digest = scope;
  const [finding] = report.entries[0].findings;
  const key = "sha256:" + sha256(jcs({ rule_id: finding.rule_id, file: finding.file, symbol: finding.symbol, snippet_hash: finding.snippet_hash }));
  const floor = structuredClone(fixture.baseline);
  const entry = floor.entries["payments::payment-health"];
  entry.scope_digest = scope;
  entry.allowed_counts = { [key]: 2 };
  await repo.write("tenet.yaml", JSON.stringify(policy));
  await repo.write(".tenet/health-baseline.json", JSON.stringify(floor));
  await repo.write("src/payments/a.ts", "before\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("src/payments/a.ts", "after\n");
  await repo.write("test/feature.test.ts", '// [AB-1]\ntest("[AB-1] passes", () => {});\n');
  repo.git(["add", "."]); repo.git(["commit", "-qm", "tested"]);
  const tested = repo.git(["rev-parse", "HEAD"]).trim();
  const repository = "fixture/project";
  const run = { repository, id: "77", attempt: 1, head: tested, workflow: "Tenet tests",
    event: "merge_group", default_branch: "main", conclusion: "success", startedAt: at };
  const xml = Buffer.from('<testsuite><testcase name="[AB-1] passes"/></testsuite>');
  const bytes = Buffer.from(JSON.stringify(report));
  const bundle = decodeBundle(new Map([
    ["bundle.json", Buffer.from(JSON.stringify({
      schema_version: 1, "x-repository": repository,
      run: { id: run.id, attempt: 1, workflow: run.workflow, job: "test", index: 0 },
      tested: { commit: tested, head: tested, base, kind: "merge-candidate" },
      "x-candidate-id": "candidate-63", "x-candidate-ref": "refs/heads/queue/main/candidate-63", "x-member-work": ["pr-7"],
      checks: [
        { name: "check-payments", exit_code: 0, outcome: "success", duration_ms: 1, report: "health.json",
          inputs: policy.checks["check-payments"].inputs, report_sha256: sha256(bytes) },
        { name: "unit", exit_code: 0, outcome: "success", duration_ms: 1, report: "unit.xml",
          inputs: [], report_sha256: sha256(xml) },
      ],
    }))],
    ["health.json", bytes], ["unit.xml", xml],
  ]));
  const files: Record<string, string> = {};
  let tip = 0;
  let refreshed = false;
  let candidateReads = 0;
  const published: string[] = [];
  const pull = { number: 7, head: tested, base, body: "## Acceptance\n- [AB-1] passes\n" };
  const records = {
    read: async (paths: string[]) => {
      if (refreshed && change === "records-unavailable" && paths.includes(overlayPath)) throw new Error("ref cannot be read");
      return { tip: String(tip), files: { ...files } };
    },
    write: async (snapshot: { tip: string | null }, changed: Record<string, string>) => {
      if (snapshot.tip !== String(tip)) return false;
      Object.assign(files, changed);
      tip++;
      return true;
    },
  };
  const result = await record({ kind: "workflow_run", repository, run, base }, {
    check: async () => {
      refreshed = true;
      tip++;
      if (change === "floor") {
        const entries = structuredClone(floor.entries);
        entries["payments::payment-health"].allowed_counts[key] = 1;
        entries["payments::payment-health"].reset_seq = 0;
        files[overlayPath] = JSON.stringify({ schema_version: 1, main_commit: base, floor_sha256: sha256(JSON.stringify(floor)),
          health_basis_digest: healthBasisDigest(entries), snapshot_sha256: "sha256:" + "a".repeat(64), entries });
      }
      return { findings: [] };
    },
    touched: async () => [], deltas: async () => [],
    policy: async () => { if (refreshed && change === "policy-unavailable") throw new Error("policy unavailable"); return policy; },
    verifyLock: async () => {},
    specification: async () => ({ blessed: false, requirements: [], blessings_changed: [] }),
  }, {
    cwd: repo.path, now: () => new Date(at), version: "0.2.0", render: renderCheckSummary, records,
    checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
    currentCandidateRevision: async (ref) => {
      if (ref === "refs/heads/main") return change === "target-moved" ? tested : base;
      candidateReads++;
      return refreshed && change === "replaced" ? base : tested;
    },
    forge: {
      getPullRequest: async () => pull,
      findPullRequests: async () => [],
      latestRun: async () => run,
      downloadBundles: async () => ({ bundles: [bundle], total: 1, missing: 0 }),
      upsertCheckRun: async ({ summary }) => { published.push(summary); },
    },
  });
  return { result, published, candidateReads };
}

test("a fresh merge-candidate report discloses detection after an unrelated records append", async (t) => {
  const { result, published, candidateReads } = await candidate(t, "unrelated");
  assert.equal(candidateReads, 2);
  assert.match(result.card.why.map(({ text }) => text).join("\n"), /merge safety: detected/);
  assert.match(published.join("\n"), /refresh before merging/i);
});

for (const [change, reason] of [
  ["floor", "basis_changed"], ["target-moved", "basis_changed"], ["replaced", "candidate_superseded"],
  ["records-unavailable", "required_control_unavailable"], ["policy-unavailable", "required_control_unavailable"],
] as const) {
  test("the recorder exposes " + reason + " when " + change, async (t) => {
    const { result, published } = await candidate(t, change);
    assert.match(result.card.why.map(({ text }) => text).join("\n"), new RegExp(reason));
    assert.match(published.join("\n"), new RegExp(reason));
  });
}


test("integration inventory keeps every first-parent commit and only exact observed facts", async (t) => {
  const repo = await tmpRepo("cp0063-inventory");
  t.after(repo.cleanup);
  repo.git(["commit", "--allow-empty", "-qm", "reviewed anchor"]);
  const anchor = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["commit", "--allow-empty", "-qm", "unobserved integration"]);
  const first = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["commit", "--allow-empty", "-qm", "observed integration"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  const fact = { integrated_at: at, work_ids: ["pr-7"], evaluation_id: "evaluation", waiver_decision_ids: [] };
  const { readHealthIntegrationInventory } = await import("../../../dist/verify/health-merge-record.js");
  const facts = new Map([[head, fact]]);
  assert.deepEqual(await readHealthIntegrationInventory(repo.path, anchor, head, facts), [
    { commit: first, first_parent: anchor },
    { commit: head, first_parent: first, fact },
  ]);
  assert.deepEqual(await readHealthIntegrationInventory(repo.path, head, head, facts), []);
  const tree = repo.git(["rev-parse", "HEAD^{tree}"]).trim();
  const unrelated = repo.git(["commit-tree", tree, "-m", "not an ancestor"]).trim();
  await assert.rejects(readHealthIntegrationInventory(repo.path, unrelated, head, facts), /reviewed anchor/);
});
