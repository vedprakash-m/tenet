import assert from "node:assert/strict";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { packageVersion } from "../helpers/packageVersion.ts";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { buildVerify, emptyDeps } from "./build.ts";

buildVerify();
const { jcs, sha256 } = await import("../../dist/core/hash.js");
const { decodeBundle } = await import("../../dist/verify/bundle.js");
const { campaignDigest } = await import("../../dist/verify/campaign-approval.js");
const { campaignAt, campaignChildAt, campaignDecision, campaignRecord } = await import("../../dist/verify/campaign-record.js");
const { loadPolicy } = await import("../../dist/policy/index.js");
const { decisionRevision } = await import("../../dist/verify/decisions.js");
const { makeRequest, recordAnswer } = await import("../../dist/verify/decisions.js");
const { record, recordAll } = await import("../../dist/verify/record.js");
const { GitRecords, persistDecisionAnswer, recordsRef } = await import("../../dist/verify/records.js");

const baseBranch = "claude/046-third";
const repository = "fixture/checkout";
const parent = "CP-1000";
const child = "CP-1001";
const at = "2026-12-23T00:00:00Z";
const body = "## Acceptance\n- [AB-1] service works\n";

function packet(id: string, title: string, campaign = false): string {
  return [
    `id: ${id}`,
    `title: ${title}`,
    "type: feature",
    "lane: careful",
    "stage: intake",
    "status: active",
    "history: [{at: 2026-12-23T00:00Z, to: intake, by: Owner}]",
    ...(campaign ? [`x-parent-campaign: ${parent}`, "x-campaign-target: svc-a"] : []),
    "",
  ].join("\n");
}

function bundle(head: string, base: string) {
  const report = Buffer.from("<testsuite><testcase name=\"[AB-1] service works\"/></testsuite>");
  return decodeBundle(new Map([
    ["bundle.json", Buffer.from(JSON.stringify({
      schema_version: 1, "x-repository": repository,
      run: { id: "42", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
      tested: { commit: head, head, base, kind: "head" },
      checks: [{ name: "unit", exit_code: 0, outcome: "success", duration_ms: 2,
        report: "report.xml", report_sha256: sha256(report), inputs: [] }],
    }))],
    ["report.xml", report],
  ]));
}

async function fixture(t: TestContext, changed: string, seed = true, level = "verify") {
  const origin = await tmpRepo("campaign-record-origin");
  const repo = await tmpRepo("campaign-record-work");
  t.after(async () => {
    await repo.cleanup();
    await origin.cleanup();
  });
  origin.git(["init", "--bare", "--quiet", "remote.git"]);
  const remote = path.join(origin.path, "remote.git");
  repo.git(["remote", "add", "origin", remote]);
  await repo.write("tenet.yaml", [
    "standard: 0.1.1",
    `level: ${level}`,
    "owners: [{id: Owner, name: Owner, forge_accounts: [Ana]}]",
    "paths: {records: tenet}",
    "specs: {id_prefix: R}",
    "checks:",
    "  unit: {run: 'node -e 0', report: junit, report_from: stdout}",
    "",
  ].join("\n"));
  await repo.write(`tenet/packets/${parent}-parent/packet.yaml`, packet(parent, "Campaign parent"));
  await repo.write(`tenet/packets/${parent}-parent/campaign.yaml`, [
    "targets: [svc-a]",
    "excluded: []",
    "scope: [services/**]",
    "stop: {failed: 1}",
    "",
  ].join("\n"));
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "campaign target"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["branch", "-M", baseBranch]);
  repo.git(["checkout", "-qb", "fixture/child"]);
  await repo.write(`tenet/packets/${child}-child/packet.yaml`, packet(child, "Campaign child", true));
  await repo.write(changed, "export const value = 1;\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "campaign child"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["push", "--quiet", "origin", `${base}:refs/heads/${baseBranch}`,
    `${head}:refs/pull/1/head`, `${head}:refs/pull/1/merge`]);

  const records = new GitRecords(repo.path);
  const digest = campaignDigest(["svc-a"], ["services/**"]);
  const decision = {
    id: "campaign-approval", kind: "approve", name: "campaign-approval", target: parent,
    subject: { kind: "campaign", digest }, actor: "Ana",
    proof: { strength: "forge-verified", via: "reply", policy_revision: decisionRevision(base) },
  };
  const filename = `decisions/${sha256(jcs(decision))}.json`;
  const empty = await records.read([]);
  if (seed) {
    assert.equal(await records.write(empty, { [filename]: jcs(decision) + "\n" }, "file campaign approval"), true);
    assert.ok(repo.git(["ls-remote", "origin", recordsRef]).trim());
    assert.deepEqual((await records.readFiledDecisions()).files, { [filename]: jcs(decision) + "\n" });
  }

  const run = { id: "42", attempt: 1, workflow: "Tenet tests", head, repository, startedAt: at };
  const pull = { number: 1, head, base, body, author: "Bot" };
  const event = { kind: "workflow_run" as const, repository, run, base };
  const deps = { ...emptyDeps, verifyLock: async () => {} };
  const options = {
    cwd: repo.path, now: () => new Date(at), version: packageVersion, render: () => "card", records,
    waitForRetry: async () => {},
    forge: {
      findPullRequests: async () => [pull], getPullRequest: async () => pull, latestRun: async () => run,
      downloadBundles: async () => ({ total: 1, missing: 0, bundles: [bundle(head, base)] }),
      pullRequestCommitters: async () => ["Bot"], upsertCheckRun: async () => {},
    },
  };
  return { event, deps, options, records };
}

test("recorder inherits a filed campaign approval for a child inside scope", async (t) => {
  const { event, deps, options, records } = await fixture(t, "services/a.ts");
  const found = await campaignChildAt(options.cwd, event.base, event.run.head, "tenet");
  assert.deepEqual(found, { work: child, parent, target: "svc-a", paths: ["services/a.ts"], configChanged: false });
  const campaign = await campaignAt(options.cwd, event.base, "tenet", parent);
  assert.equal(campaign?.id, parent);
  assert.ok(campaign);
  assert.equal((await loadPolicy({ ref: event.base, cwd: options.cwd })).level, "verify");
  assert.equal((await campaignDecision(records, repository, campaign, decisionRevision(event.base), 1))?.actor, "Ana");
  const covered = await campaignRecord({ cwd: options.cwd, base: event.base, head: event.run.head, records: "tenet",
    repository, store: records, pr: 1, author: "Bot", committers: ["Bot"], protected: [], at, policyRevision: decisionRevision(event.base) });
  assert.deepEqual(covered?.inheritance, { inherited: true, decision: "campaign-approval", approved_by: "Ana" });
  const results = await recordAll(event, deps, options);
  assert.equal(results.length, 1);
  const [result] = results;
  assert.ok(result);
  assert.equal(result.wrote, true);
  assert.ok(result.card.why.some(({ text }) => text.includes("campaign approval: inherited")), JSON.stringify(result.card.why));
  const latest = (await records.read(["proof/pr-1/latest"])).files["proof/pr-1/latest"];
  assert.ok(latest);
  assert.equal(JSON.parse(latest).evaluation_id, result.card.evaluation_id);
});

test("recorder reports an outside-scope child without inheriting the filed approval", async (t) => {
  const { event, deps, options } = await fixture(t, "other/a.ts");
  const result = await record(event, deps, options);
  assert.equal(result.wrote, true);
  const notes = result.card.why.map(({ text }) => text).filter((text) => /campaign/i.test(text));
  assert.ok(notes.some((text) => text.includes("outside-scope")), notes.join("\n"));
  assert.ok(!notes.some((text) => text.includes("campaign approval: inherited")), notes.join("\n"));
});

test("recorder requests a missing campaign approval from the target's owners", async (t) => {
  const { event, deps, options, records } = await fixture(t, "services/a.ts", false);
  const posted: string[] = [];
  Object.assign(options.forge, { postDecisionRequest: async (_pr: number, text: string) => {
    posted.push(text);
    return { visible_source_id: "1", presented_at: at };
  } });
  const result = await record(event, deps, options);
  assert.equal(result.wrote, true);
  assert.equal(posted.length, 1);
  assert.match(posted[0] ?? "", /Approve campaign CP-1000/);
  const stored = (await records.readDecisions(1)).files;
  assert.ok(Object.entries(stored).some(([name, raw]) => name.startsWith("decisions/requests/") &&
    JSON.parse(raw).decision_name === "campaign-approval"));
  const answer = await persistDecisionAnswer({ pr: 1, store: records, current: { evaluation_id: result.card.evaluation_id, commit: event.run.head },
    event: { kind: "issue_comment", repository, source_id: "2", content_digest: "sha256:" + "b".repeat(64),
      created_at: "2026-12-23T00:00:01Z", actor_login: "Ana", body: `/tenet approve @${result.card.evaluation_id}` } });
  assert.equal(answer.kept, true);
  assert.equal(answer.result.decision?.name, "campaign-approval");
  const again = await record(event, deps, options);
  assert.ok(again.card.why.some(({ text }) => text.includes("campaign approval: inherited")));
  assert.equal(again.wrote, true);
  assert.equal(posted.length, 1);
});

test("observe projects keep their recorder card unchanged when campaign files exist", async (t) => {
  const { event, deps, options } = await fixture(t, "services/a.ts", true, "observe");
  const result = await record(event, deps, options);
  assert.ok(!result.card.why.some(({ text }) => text.includes("campaign approval:")));
});

test("campaign approval replies retain their decision name", () => {
  const request = makeRequest({
    repository, work: "pr-1", target: parent, subject: { kind: "campaign", digest: campaignDigest(["svc-a"], ["services/**"]) },
    decision_kind: "approve", decision_name: "campaign-approval", question: "Approve campaign?", choices: [],
    evaluation_id: "evaluation", policy_revision: decisionRevision("a".repeat(40)), allowed_actors: ["Owner"],
  });
  const presentation = { request_id: request.request_id, repository, work: "pr-1", evaluation_id: "evaluation",
    commit: "a".repeat(40), presented_at: "2026-12-23T00:00:00Z", visible_source_id: "1",
    proof: { owners: [{ id: "Owner", forge_accounts: ["Ana"] }], level: "verify" as const,
      pr_author: "Bot", minimum_strength: "forge-verified" as const } };
  const answer = recordAnswer(request, { kind: "issue_comment", repository, source_id: "2",
    content_digest: "sha256:" + "b".repeat(64), created_at: "2026-12-23T00:01:00Z",
    actor_login: "Ana", body: "/tenet approve @evaluation" }, {
    current_evaluation_id: "evaluation", current_tested_commit: "a".repeat(40), presentation, eligible_count: 1,
  });
  assert.equal(answer.decision?.name, "campaign-approval");
});
