import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { jcs, sha256 } from "../../../dist/core/hash.js";
import { renderCheckSummary } from "../../../dist/verify/card.js";
import { decodeBundle } from "../../../dist/verify/bundle.js";
import { decisionRevision } from "../../../dist/verify/decisions.js";
import { healthScopeDigest } from "../../../dist/verify/health.js";
import { readHealthAdmissionScope } from "../../../dist/verify/health-admission.js";
import { record } from "../../../dist/verify/record.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const repository = "fixture/project";
const now = "2026-12-24T12:00:00Z";
const observed = "2026-12-23T10:00:00Z";
const fixture = JSON.parse(readFileSync("pkg/conformance/health/p08-native-enforce/input.json", "utf8"));
const finding = JSON.parse(readFileSync("pkg/conformance/health/n26-one-line-regression/report.json", "utf8"));
const h = (value: string | Buffer) => `sha256:${sha256(value)}`;

async function world(t: TestContext, setup: { approved?: boolean; level?: "verify" | "protect"; health?: boolean; rule?: "advise"; lane?: string; area?: "payments" | "docs" | "other"; opened?: string; gap?: boolean; indexed?: boolean; unreadable?: boolean; review?: "standing" | "dismissed" | "edited" } = {}) {
  const repo = await tmpRepo("cp0063-hold-record");
  t.after(repo.cleanup);
  const policy = structuredClone(fixture.policy);
  policy.level = setup.level ?? "verify";
  if (setup.rule) policy.rules["health-ratchet"] = setup.rule;
  policy.specs = { id_prefix: "R" };
  policy.paths = { records: "tenet" };
  policy.checks.unit = { run: "fixture", report: "junit" };
  const indicator = policy.health.indicators["payment-health"];
  const scope = healthScopeDigest(indicator, { ...policy.areas.payments, source: "tenet.yaml" });
  const report = structuredClone(finding);
  report.scope_digest = scope;
  const item = report.entries[0].findings[0];
  const fingerprint = h(jcs({ rule_id: item.rule_id, file: item.file, symbol: item.symbol, snippet_hash: item.snippet_hash }));
  const floor = structuredClone(fixture.baseline);
  floor.entries["payments::payment-health"].scope_digest = scope;
  floor.entries["payments::payment-health"].allowed_counts = { [fingerprint]: 2 };
  const commit = (message: string) => { repo.git(["add", "."]); repo.git(["commit", "--allow-empty", "-qm", message]); return repo.git(["rev-parse", "HEAD"]).trim(); };
  if (setup.health === false) { delete policy.health; delete policy.rules["health-ratchet"]; }
  await repo.write("tenet.yaml", JSON.stringify(policy));
  await repo.write(".tenet/health-baseline.json", JSON.stringify(floor));
  await repo.write("src/payments/a.ts", "before\n");
  const anchor = await commit("anchor");
  if (setup.health !== false) policy.health.integration_anchor = { repository, default_branch: "main", commit: anchor, sequence: 0,
    health_floor: h(Buffer.from(JSON.stringify(floor))), approval_pr: 9 };
  await repo.write("tenet.yaml", JSON.stringify(policy));
  const approvedHead = await commit("approved start");
  const missing = await commit("missing merge record");
  const changed = setup.area === "docs" ? "docs/readme.md" : setup.area === "other" ? "misc/a.ts" : "src/payments/a.ts";
  await repo.write(changed, "after\n");
  await repo.write("test/feature.test.ts", '// [AB-1]\ntest("[AB-1] passes", () => {});\n');
  if (setup.lane) {
    await repo.write("tenet/packets/CP-0001/packet.yaml", `id: CP-0001\ntitle: A change\nlane: ${setup.lane}\n`);
    if (setup.lane === "careful" || setup.lane === "deep") {
      await repo.write("tenet/packets/CP-0001/definition.md", "A real definition.\n");
      await repo.write("tenet/packets/CP-0001/criteria.json", JSON.stringify({ schema_version: 1, work: "CP-0001", implements: [],
        acceptance: [{ id: "AB-1", text: "Works", class: "outcome", methods: ["test"], pass_rule: "binary", test_ids: [] }] }));
    }
  }
  const head = await commit("pull request");
  const files: Record<string, string> = {};
  if (setup.lane === "careful" || setup.lane === "deep") {
    const definition = h(Buffer.from("A real definition.\n"));
    const criteria = h(Buffer.from(JSON.stringify({ schema_version: 1, work: "CP-0001", implements: [],
      acceptance: [{ id: "AB-1", text: "Works", class: "outcome", methods: ["test"], pass_rule: "binary", test_ids: [] }] })));
    files[`observations/pr-8/${"2".repeat(64)}.json`] = JSON.stringify({ kind: "decision-observation",
      data: { repository, pr: 8, decision: { kind: "approve", name: "approve-definition", target: "CP-0001",
        actor: "payments", subject: { kind: "definition", digest: definition, base: decisionRevision(missing) },
        proof: { strength: "forge-verified", via: "review", policy_revision: decisionRevision(missing) },
        "x-criteria-digest": criteria } } });
    if (setup.review) {
      const filed = `observations/pr-8/${"2".repeat(64)}.json`;
      const approval = JSON.parse(files[filed]!);
      const review = { forge_source_id: "42", state: "approved", created_at: observed, content_digest: h("approved"), forge_actor: "pay-owner" };
      Object.assign(approval.data, { source_kind: "pull_request_review", observation: review });
      files[filed] = JSON.stringify(approval);
      if (setup.review !== "standing") {
        const later = setup.review === "dismissed" ? { state: "dismissed" } : { observed_at: "2026-12-23T11:00:00Z", revoked: true };
        files[`observations/pr-8/${"3".repeat(64)}.json`] = JSON.stringify({ kind: "decision-observation",
          data: { repository, pr: 8, source_kind: "pull_request_review", decision: null,
            observation: { ...review, content_digest: h("later"), ...later } } });
      }
    }
  }
  if (setup.approved !== false) {
    const decision = { kind: "approve", name: "change-policy", target: "health.integration_anchor", actor: "payments",
      subject: { kind: "commit", digest: decisionRevision(approvedHead), base: decisionRevision(anchor) },
      proof: { strength: "forge-verified", via: "review", policy_revision: decisionRevision(anchor) } };
    files[`observations/pr-9/${"1".repeat(64)}.json`] = JSON.stringify({ kind: "decision-observation",
      data: { repository, pr: 9, observation: { forge_actor: "pay-owner" }, decision } });
  }
  if (setup.gap !== false) {
    for (const commit of [approvedHead, missing]) {
      files[`health/integrations/${commit}.json`] = JSON.stringify({ schema_version: 1, integration_commit: commit,
        first_observed_at: observed, evidence_store_path: null,
        receipt_digest: setup.indexed && commit === missing ? h("lost") : null, conflicts: [] });
    }
  }
  const records = {
    read: async () => ({ tip: "1", files: { ...files } }),
    readDecisions: async () => ({ tip: "1", files: { ...files } }),
    readFiledDecisions: async () => ({ tip: "1", files: { ...files } }),
    write: async (_snapshot: unknown, values: Record<string, string>) => { Object.assign(files, values); return true; },
  };
  const kept: Record<string, string> = {};
  const evidence = { read: async () => ({ tip: null, files: { ...kept } }),
    write: async (_snapshot: unknown, values: Record<string, string>) => { Object.assign(kept, values); return true; } };
  const key = generateKeyPairSync("ed25519");
  const signingKey = { private_key: key.privateKey, key_id: "fixture" };
  const xml = Buffer.from('<testsuite><testcase name="[AB-1] passes"/></testsuite>');
  const bytes = Buffer.from(JSON.stringify(report));
  const bundle = decodeBundle(new Map([
    ["bundle.json", Buffer.from(JSON.stringify({ schema_version: 1, "x-repository": repository,
      run: { id: "77", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
      tested: { commit: head, head, base: missing, kind: "head" },
      checks: [
        { name: "check-payments", exit_code: 0, outcome: "success", duration_ms: 1, report: "health.json",
          inputs: policy.checks["check-payments"].inputs, report_sha256: sha256(bytes) },
        { name: "unit", exit_code: 0, outcome: "success", duration_ms: 1, report: "unit.xml", inputs: [], report_sha256: sha256(xml) },
      ] }))],
    ["health.json", bytes], ["unit.xml", xml],
  ]));
  const run = { repository, id: "77", attempt: 1, head, workflow: "Tenet tests", event: "pull_request",
    branch: "feature", default_branch: "main", conclusion: "success", startedAt: now };
  const pull = { number: 8, head, base: missing, body: "## Acceptance\n- [AB-1] passes\n", author: "someone",
    createdAt: setup.opened ?? "2026-12-24T11:00:00Z" };
  const published: string[] = [];
  const result = await record({ kind: "workflow_run", repository, run, base: missing, pulls: [8] }, {
    check: async () => ({ findings: [] }), touched: async () => [], deltas: async () => [],
    policy: async (ref) => {
      if (setup.unreadable && ref === missing) throw new Error("policy unavailable");
      return JSON.parse(repo.git(["show", `${ref}:tenet.yaml`]));
    }, verifyLock: async () => {}, specification: async () => ({ blessed: false, requirements: [], blessings_changed: [] }),
  }, { cwd: repo.path, now: () => new Date(now), version: "0.4.5", render: renderCheckSummary, records, evidence,
    ...(setup.level === "protect" ? {} : { signingKey }),
    checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
    forge: { getPullRequest: async (number) => number === 9 ? { number, head: approvedHead, base: anchor,
      body: "", author: "someone", mergedAt: "2026-12-23T09:00:00Z", mergeCommit: approvedHead } : pull,
      findPullRequests: async () => [pull], latestRun: async () => run,
      downloadBundles: async () => ({ total: 1, missing: 0, bundles: [bundle] }),
      upsertCheckRun: async ({ summary }) => { published.push(summary); } },
  });
  return { result, published, missing };
}

test("CP0063: an approved start holds a new quick PR in an affected area and names the missing records and fix", async (t) => {
  const { result, published, missing } = await world(t);
  assert.equal(result.conclusion, "failure");
  const why = result.card.why.map(({ text }) => text).join("\n");
  assert.match(why, /new quick work in payments is held/);
  assert.ok(why.includes(missing));
  assert.match(why, /restore those records or re-run the recorder at verify/i);
  assert.ok(published.join("\n").includes(missing));
});

test("CP0063: old PRs, unaffected areas, careful/deep lanes and missing starts stay advisory", async (t) => {
  for (const setup of [{ opened: "2026-12-23T11:00:00Z" }, { area: "other" as const },
    { lane: "careful" }, { lane: "deep" }, { approved: false }, { gap: false }]) {
    const { result } = await world(t, setup);
    assert.equal(result.conclusion, "success", JSON.stringify({ setup, why: result.card.why, rules: result.card.rules }));
    assert.doesNotMatch(result.card.why.map(({ text }) => text).join("\n"), /is held/);
  }
});

test("CP0063: only a definition approval whose review still stands passes a new careful packet", async (t) => {
  const standing = await world(t, { lane: "careful", review: "standing" });
  assert.doesNotMatch(standing.result.card.why.map(({ text }) => text).join("\n"), /is held/);
  for (const review of ["dismissed", "edited"] as const) {
    const { result } = await world(t, { lane: "careful", review });
    assert.equal(result.conclusion, "failure", review);
    assert.match(result.card.why.map(({ text }) => text).join("\n"), /is held/, review);
  }
});

test("CP0063: explicit express packets hold; lower levels and advisory health do not", async (t) => {
  const express = await world(t, { lane: "express" });
  assert.equal(express.result.conclusion, "failure");
  assert.match(express.result.card.why.map(({ text }) => text).join("\n"), /new express work in payments is held/);
  const protect = await world(t, { level: "protect" });
  assert.equal(protect.result.conclusion, "success");
  assert.doesNotMatch(protect.result.card.why.map(({ text }) => text).join("\n"), /is held/);
  const advisory = await world(t, { rule: "advise" });
  assert.equal(advisory.result.conclusion, "success");
  assert.doesNotMatch(advisory.result.card.why.map(({ text }) => text).join("\n"), /is held/);
  const absent = await world(t, { health: false });
  assert.equal(absent.result.conclusion, "success");
  assert.doesNotMatch(absent.result.card.why.map(({ text }) => text).join("\n"), /is held/);
});

test("CP0063: an unreadable approved start is advisory, never a hold", async (t) => {
  const { result } = await world(t, { unreadable: true });
  assert.doesNotMatch(result.card.why.map(({ text }) => text).join("\n"), /is held/);
});

test("CP0063: a lost indexed receipt is a durable provenance failure and holds a new PR", async (t) => {
  const { result, missing } = await world(t, { indexed: true });
  assert.equal(result.conclusion, "failure");
  const why = result.card.why.map(({ text }) => text).join("\n");
  assert.match(why, /is held/);
  assert.ok(why.includes(missing));
});

test("CP0063: packet lane claims cannot bypass a hold, and deleted packets are ignored", async (t) => {
  const repo = await tmpRepo("cp0063-hold-scope");
  t.after(repo.cleanup);
  await repo.write("src/pay/a.ts", "base\n");
  await repo.write("tenet/packets/old/packet.yaml", "id: CP-0001\nlane: careful\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  const areas = new Map([["pay", { paths: ["src/pay/**"] }]]);
  await repo.write("src/pay/a.ts", "changed\n");
  await repo.write("tenet/packets/dodge/packet.yaml", "id: CP-0002\nlane: careful\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "dodge"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  assert.equal((await readHealthAdmissionScope(repo.path, base, head, "tenet", areas)).lane, "quick");
  await repo.write("tenet/packets/dodge/packet.yaml", "lane: bogus\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "invalid"]);
  const invalid = repo.git(["rev-parse", "HEAD"]).trim();
  assert.equal((await readHealthAdmissionScope(repo.path, base, invalid, "tenet", areas)).lane, "quick");
  repo.git(["rm", "tenet/packets/old/packet.yaml"]); repo.git(["commit", "-qm", "delete"]);
  const deleted = repo.git(["rev-parse", "HEAD"]).trim();
  assert.equal((await readHealthAdmissionScope(repo.path, base, deleted, "tenet", areas)).lane, "quick");
  repo.git(["rm", "tenet/packets/dodge/packet.yaml"]);
  await repo.write("tenet/packets/old/packet.yaml", "id: CP-0001\ntitle: Existing\nlane: careful\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "existing"]);
  const existing = repo.git(["rev-parse", "HEAD"]).trim();
  assert.equal((await readHealthAdmissionScope(repo.path, base, existing, "tenet", areas)).lane, "careful");
});

test("CP0063: target-only changes do not make an unrelated PR affect a declined area", async (t) => {
  const repo = await tmpRepo("cp0063-hold-merge-base");
  t.after(repo.cleanup);
  await repo.write("README.md", "base\n"); repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  const fork = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("src/pay/target.ts", "target\n"); repo.git(["add", "."]); repo.git(["commit", "-qm", "target"]);
  const target = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["checkout", "-qb", "feature", fork]);
  await repo.write("README.md", "feature\n"); repo.git(["add", "."]); repo.git(["commit", "-qm", "feature"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  const areas = new Map([["pay", { paths: ["src/pay/**"] }]]);
  assert.deepEqual((await readHealthAdmissionScope(repo.path, target, head, "tenet", areas)).areas, []);
});

for (const [name, before, after] of [
  ["quick to careful", "quick", "careful"],
  ["express to deep", "express", "deep"],
  ["malformed to careful", "[broken", "careful"],
  ["honest careful at merge base", "careful", "careful"],
] as const) {
  test(`CP0063: merge-base lane trusts only an already careful/deep packet: ${name}`, async (t) => {
    const repo = await tmpRepo("cp0063-hold-base-lane");
    t.after(repo.cleanup);
    await repo.write("src/pay/a.ts", "base\n");
    await repo.write("tenet/packets/CP-0001/packet.yaml", `id: CP-0001\ntitle: Original\nlane: ${before}\n`);
    repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
    const base = repo.git(["rev-parse", "HEAD"]).trim();
    await repo.write("src/pay/a.ts", "changed\n");
    await repo.write("tenet/packets/CP-0001/packet.yaml", `id: CP-0001\ntitle: Changed\nlane: ${after}\n`);
    repo.git(["add", "."]); repo.git(["commit", "-qm", "head"]);
    const head = repo.git(["rev-parse", "HEAD"]).trim();
    const areas = new Map([["pay", { paths: ["src/pay/**"] }]]);
    assert.equal((await readHealthAdmissionScope(repo.path, base, head, "tenet", areas)).lane,
      before === "careful" ? "careful" : "quick");
  });
}

test("CP0063: a packet added on main after the fork cannot give the PR an unapproved careful lane", async (t) => {
  const repo = await tmpRepo("cp0063-hold-fork-lane");
  t.after(repo.cleanup);
  await repo.write("README.md", "base\n"); repo.git(["add", "."]); repo.git(["commit", "-qm", "fork"]);
  const fork = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("tenet/packets/CP-0001/packet.yaml", "id: CP-0001\ntitle: Main\nlane: quick\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "main"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["checkout", "-qb", "feature", fork]);
  await repo.write("src/pay/a.ts", "feature\n");
  await repo.write("tenet/packets/CP-0001/packet.yaml", "id: CP-0001\ntitle: Feature\nlane: careful\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "feature"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  const areas = new Map([["pay", { paths: ["src/pay/**"] }]]);
  assert.equal((await readHealthAdmissionScope(repo.path, base, head, "tenet", areas)).lane, "quick");
});
