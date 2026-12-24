import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { packageVersion } from "../helpers/packageVersion.ts";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { buildVerify, emptyDeps } from "./build.ts";

buildVerify();
const { policyDigestAt } = await import("../../dist/verify/policy-digest.js");
const { jcs, sha256 } = await import("../../dist/core/hash.js");
const { decodeBundle } = await import("../../dist/verify/bundle.js");
const { campaignDigest } = await import("../../dist/verify/campaign-approval.js");
const { campaignAt, campaignChildAt, campaignDecision, campaignRecord, campaignRequestEligible } = await import("../../dist/verify/campaign-record.js");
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
    ...(campaign ? [`x-parent-campaign: ${parent}`, "campaign_target: svc-a"] : []),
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

async function fixture(t: TestContext, changed: string, seed = true, level = "verify", setup: {
  owner?: string; parentFolder?: string; scope?: string[]; noCampaign?: boolean;
  baseFiles?: Record<string, string>; childFiles?: Record<string, string>;
} = {}) {
  const origin = await tmpRepo("campaign-record-origin");
  const repo = await tmpRepo("campaign-record-work");
  t.after(async () => {
    await repo.cleanup();
    await origin.cleanup();
  });
  const parentFolder = setup.parentFolder ?? `${parent}-parent`;
  const scope = setup.scope ?? ["services/**"];
  origin.git(["init", "--bare", "--quiet", "remote.git"]);
  const remote = path.join(origin.path, "remote.git");
  repo.git(["remote", "add", "origin", remote]);
  await repo.write("tenet.yaml", [
    "standard: 0.1.1",
    `level: ${level}`,
    ...level === "assure" ? ["holdout: {mode: external, check: hidden-cases, app: 4242}"] : [],
    `owners: [${setup.owner ?? "{id: Owner, name: Owner, forge_accounts: [Ana]}"}]`,
    "paths: {records: tenet}",
    "specs: {id_prefix: R}",
    "checks:",
    "  unit: {run: 'node -e 0', report: junit, report_from: stdout}",
    "",
  ].join("\n"));
  if (!setup.noCampaign) {
    await repo.write(`tenet/packets/${parentFolder}/packet.yaml`, packet(parent, "Campaign parent"));
    await repo.write(`tenet/packets/${parentFolder}/campaign.yaml`, [
      "targets: [svc-a]",
      "excluded: []",
      `scope: [${scope.join(", ")}]`,
      "stop: {failed: 1}",
      "",
    ].join("\n"));
  }
  for (const [name, contents] of Object.entries(setup.baseFiles ?? {})) await repo.write(name, contents);
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "campaign target"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  policyOf.set(base, (await policyDigestAt(repo.path, base))!);
  repo.git(["branch", "-M", baseBranch]);
  repo.git(["checkout", "-qb", "fixture/child"]);
  await repo.write(`tenet/packets/${child}-child/packet.yaml`, packet(child, "Campaign child", !setup.noCampaign));
  await repo.write(changed, "export const value = 1;\n");
  for (const [name, contents] of Object.entries(setup.childFiles ?? {})) await repo.write(name, contents);
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "campaign child"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["push", "--quiet", "origin", `${base}:refs/heads/${baseBranch}`,
    `${head}:refs/pull/1/head`, `${head}:refs/pull/1/merge`]);

  const records = new GitRecords(repo.path);
  const digest = campaignDigest(["svc-a"], scope);
  const decision = {
    id: "campaign-approval", kind: "approve", name: "campaign-approval", target: parent,
    subject: { kind: "campaign", digest }, actor: "Ana",
    proof: { strength: "forge-verified", via: "reply", policy_revision: decisionRevision(base) },
    "x-policy-digest": policyOf.get(base),
  };
  const key = sha256(jcs(decision));
  const filename = `decisions/${key}.json`;
  const empty = await records.read([]);
  if (seed) {
    const observation = `observations/pr-1/${key}.json`;
    assert.equal(await records.write(empty, { [filename]: jcs(decision) + "\n",
      [observation]: jcs({ kind: "decision-observation", schema_version: 1, data: { repository, pr: 1,
        source_kind: "issue_comment", decision, observation: { forge_source_id: key, created_at: at,
          content_digest: `sha256:${key}` }, findings: [] } }) + "\n" }, "file campaign approval"), true);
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
  return { event, deps, options, records, pull, repo };
}

/** The recorder's digest of `tenet.yaml` at each fixture's base commit. */
const policyOf = new Map<string, string>();

const paymentsOwner = "{id: payments, name: Payments, forge_accounts: [alice]}";

function campaignAnswer(base: string, extra: Record<string, unknown> = {}) {
  return {
    id: "campaign-approval", kind: "approve", name: "campaign-approval", target: parent,
    subject: { kind: "campaign", digest: campaignDigest(["svc-a"], ["services/**"]) }, actor: "Ana",
    proof: { strength: "forge-verified", via: "reply", policy_revision: decisionRevision(base) },
    "x-policy-digest": policyOf.get(base),
    ...extra,
  };
}

function campaignRequest(base: string, extra: Record<string, unknown> = {}) {
  return makeRequest({
    repository, work: "pr-1", target: parent,
    subject: { kind: "campaign", digest: campaignDigest(["svc-a"], ["services/**"]) },
    decision_kind: "approve", decision_name: "campaign-approval", question: "Approve campaign?",
    choices: [{ id: "1", label: "stop" }, { id: "2", label: "revise" }, { id: "3", label: "approve" }],
    evaluation_id: "evaluation", policy_revision: decisionRevision(base), allowed_actors: ["Owner"], ...extra,
  });
}

function answerFiles(request: ReturnType<typeof campaignRequest>, decision: ReturnType<typeof campaignAnswer>,
  key: string, observationRepository = repository, time = "2026-12-23T00:00:01Z") {
  return {
    [`decisions/${key}.json`]: jcs(decision) + "\n",
    [`observations/pr-1/${key}.json`]: jcs({
      kind: "decision-observation", schema_version: 1,
      data: { repository: observationRepository, pr: 1, source_kind: "issue_comment", request_id: request.request_id,
        decision, candidate: decision, observation: { forge_source_id: key, created_at: time,
          content_digest: `sha256:${key}` }, findings: [] },
    }) + "\n",
  };
}

async function writeCampaignFiles(records: InstanceType<typeof GitRecords>, files: Record<string, string>) {
  assert.equal(await records.write(await records.read([]), files, "file campaign test records"), true);
}

function coverage(options: { cwd: string }, records: InstanceType<typeof GitRecords>, base: string, head: string,
  extra: { author?: string; committers?: string[]; protected?: string[] } = {}) {
  return campaignRecord({ cwd: options.cwd, base, head, records: "tenet", repository, store: records, pr: 1,
    author: "Bot", committers: ["Bot"], protected: [], at, ...extra });
}

test("recorder inherits a filed campaign approval for a child inside scope", async (t) => {
  const { event, deps, options, records } = await fixture(t, "services/a.ts");
  const found = await campaignChildAt(options.cwd, event.base, event.run.head, "tenet");
  assert.deepEqual(found, { work: child, parent, target: "svc-a", paths: ["services/a.ts"], configChanged: false });
  const campaign = await campaignAt(options.cwd, event.base, "tenet", parent);
  assert.equal(campaign?.id, parent);
  assert.ok(campaign);
  assert.equal((await loadPolicy({ ref: event.base, cwd: options.cwd })).level, "verify");
  assert.equal((await campaignDecision(records, repository, campaign, policyOf.get(event.base), 1))?.actor, "Ana");
  const covered = await campaignRecord({ cwd: options.cwd, base: event.base, head: event.run.head, records: "tenet",
    repository, store: records, pr: 1, author: "Bot", committers: ["Bot"], protected: [], at });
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
    policyDigest: await policyDigestAt(options.cwd, event.base),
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

test("campaign owner payments cannot inherit when alice authored or committed the child", async (t) => {
  for (const [label, author, committers] of [
    ["author", "alice", ["Bot"]],
    ["committer", "Bot", ["Bot", "ALICE"]],
  ] as const) {
    await t.test(label, async (t) => {
      const { event, deps, options, records, pull } = await fixture(t, "services/a.ts", false, "verify", { owner: paymentsOwner });
      const decision = campaignAnswer(event.base, { actor: "payments" });
      await writeCampaignFiles(records, answerFiles(campaignRequest(event.base), decision, sha256(jcs(decision))));
      pull.author = author;
      options.forge.pullRequestCommitters = async () => [...committers];
      const campaign = await campaignAt(options.cwd, event.base, "tenet", parent);
      assert.ok(campaign);
      assert.equal((await campaignDecision(records, repository, campaign, policyOf.get(event.base), 1))?.actor, "payments");
      const direct = await coverage(options, records, event.base, event.run.head, { author, committers: [...committers] });
      assert.deepEqual(direct?.inheritance, { inherited: false, reason: "self-approval" });
      const result = await record(event, deps, options);
      assert.equal(result.wrote, true);
      assert.ok(result.card.why.some(({ text }) => text === "campaign approval: not inherited (self-approval)"),
        JSON.stringify(result.card.why));
    });
  }
});

test("bare person-present campaign approval does not inherit at assure", async (t) => {
  const { event, deps, options, records } = await fixture(t, "services/a.ts", false, "assure");
  const decision = campaignAnswer(event.base, { proof: { strength: "person-present", via: "manual",
    policy_revision: decisionRevision(event.base) } });
  await writeCampaignFiles(records, answerFiles(campaignRequest(event.base), decision, sha256(jcs(decision))));
  const direct = await coverage(options, records, event.base, event.run.head);
  assert.deepEqual(direct?.inheritance, { inherited: false, reason: "weak-proof" });
  const result = await record(event, deps, options);
  assert.ok(result.card.why.some(({ text }) => text === "campaign approval: not inherited (weak-proof)"),
    JSON.stringify(result.card.why));
});

test("filed campaign approvals require a matching repository-scoped request or observation", async (t) => {
  for (const scenario of ["foreign", "foreign-request", "foreign-observation", "local"] as const) {
    await t.test(scenario, async (t) => {
      const { event, options, records } = await fixture(t, "services/a.ts", false);
      const foreign = "another/project";
      const requestRepository = scenario === "foreign" || scenario === "foreign-request" ? foreign : repository;
      const observationRepository = scenario === "foreign" || scenario === "foreign-observation" ? foreign : repository;
      const request = campaignRequest(event.base, { repository: requestRepository });
      const decision = campaignAnswer(event.base, { actor: "Owner", request_id: request.request_id,
        evaluation_id: request.evaluation_id });
      const key = "a".repeat(64);
      await writeCampaignFiles(records, {
        [`decisions/requests/${request.request_id.slice(7)}.json`]: jcs(request) + "\n",
        ...answerFiles(request, decision, key, observationRepository),
      });
      const campaign = await campaignAt(options.cwd, event.base, "tenet", parent);
      assert.ok(campaign);
      const found = await campaignDecision(records, repository, campaign, policyOf.get(event.base), 1);
      const direct = await coverage(options, records, event.base, event.run.head);
      if (scenario === "local") {
        assert.equal(found?.actor, "Owner");
        assert.equal(direct?.inheritance.inherited, true);
      } else {
        assert.equal(found, undefined);
        assert.equal(direct?.inheritance.inherited, false);
      }
    });
  }
});

test("a foreign repository cannot supply a campaign approval through an unscoped filed decision", async (t) => {
  const { event, options, records } = await fixture(t, "services/a.ts", false);
  const foreign = "another/project";
  const request = campaignRequest(event.base, { repository: foreign });
  const decision = campaignAnswer(event.base, { actor: "Owner", request_id: request.request_id, evaluation_id: request.evaluation_id,
    "x-repository": foreign });
  await writeCampaignFiles(records, {
    [`decisions/requests/${request.request_id.slice(7)}.json`]: jcs(request) + "\n",
    [`decisions/${sha256(jcs(decision))}.json`]: jcs(decision) + "\n",
  });
  const campaign = await campaignAt(options.cwd, event.base, "tenet", parent);
  assert.ok(campaign);
  assert.equal(await campaignDecision(records, repository, campaign, policyOf.get(event.base), 1), undefined);
  assert.equal((await coverage(options, records, event.base, event.run.head))?.inheritance.inherited, false);
});

test("competing campaign stop and revise choices suppress an earlier approve", async (t) => {
  for (const choice of ["1", "2"]) {
    await t.test(choice === "1" ? "stop" : "revise", async (t) => {
      const { event, deps, options, records } = await fixture(t, "services/a.ts", false);
      const request = campaignRequest(event.base);
      const binding = { actor: "Owner", request_id: request.request_id, evaluation_id: request.evaluation_id };
      const approve = campaignAnswer(event.base, binding);
      const chosen = campaignAnswer(event.base, { ...binding, kind: "choose", choice_id: choice });
      await writeCampaignFiles(records, {
        [`decisions/requests/${request.request_id.slice(7)}.json`]: jcs(request) + "\n",
        ...answerFiles(request, approve, "a".repeat(64), repository, "2026-12-23T00:00:01Z"),
        ...answerFiles(request, chosen, "b".repeat(64), repository, "2026-12-23T00:00:02Z"),
      });
      const campaign = await campaignAt(options.cwd, event.base, "tenet", parent);
      assert.ok(campaign);
      assert.notEqual((await campaignDecision(records, repository, campaign, policyOf.get(event.base), 1))?.kind, "approve");
      const direct = await coverage(options, records, event.base, event.run.head);
      assert.equal(direct?.inheritance.inherited, false);
      const result = await record(event, deps, options);
      assert.equal(result.wrote, true);
      assert.ok(result.card.why.some(({ text }) => text.startsWith("campaign approval: not inherited")),
        JSON.stringify(result.card.why));
      assert.ok(!result.card.why.some(({ text }) => text === "campaign approval: inherited"), JSON.stringify(result.card.why));
    });
  }
});

test("campaign approval replies keep stop and revise as named competing choices", () => {
  const revision = "a".repeat(40);
  const request = campaignRequest(revision);
  const presentation = { request_id: request.request_id, repository, work: "pr-1", evaluation_id: "evaluation",
    commit: revision, presented_at: at, visible_source_id: "1",
    proof: { owners: [{ id: "Owner", forge_accounts: ["Ana"] }], level: "verify" as const,
      pr_author: "Bot", minimum_strength: "forge-verified" as const } };
  for (const choice of ["1", "2"]) {
    const answer = recordAnswer(request, { kind: "issue_comment", repository, source_id: choice,
      content_digest: `sha256:${choice.repeat(64)}`, created_at: "2026-12-23T00:01:00Z",
      actor_login: "Ana", body: `/tenet pick ${choice} @evaluation` }, {
      current_evaluation_id: "evaluation", current_tested_commit: revision, presentation, eligible_count: 1,
    });
    assert.equal(answer.decision?.name, "campaign-approval");
    assert.equal(answer.decision?.kind, "choose");
    assert.equal(answer.decision?.choice_id, choice);
  }
});

test("campaign child paths retain .tenet files so explicit protection can block inheritance", async (t) => {
  const changed = ".tenet/runner/cache.json";
  const scope = ["services/**", ".tenet/**"];
  const { event, options, records } = await fixture(t, changed, true, "verify", {
    scope, childFiles: { "services/a.ts": "export const value = 1;\n" },
  });
  const found = await campaignChildAt(options.cwd, event.base, event.run.head, "tenet");
  assert.deepEqual(found?.paths, [changed, "services/a.ts"]);
  const direct = await coverage(options, records, event.base, event.run.head, { protected: [changed] });
  assert.deepEqual(direct?.paths, [changed, "services/a.ts"]);
  assert.deepEqual(direct?.inheritance, { inherited: false, reason: "protected-change" });
});

test("campaign.yaml edits in a differently named folder are detected by the adjacent packet ID", async (t) => {
  const folder = "renamed-campaign";
  const campaignFile = `tenet/packets/${folder}/campaign.yaml`;
  const { event, options, records } = await fixture(t, "services/a.ts", true, "verify", {
    parentFolder: folder,
    childFiles: { [campaignFile]: "targets: [svc-a]\nexcluded: []\nscope: [services/**]\nstop: {failed: 1}\n# edited\n" },
  });
  assert.equal((await campaignAt(options.cwd, event.base, "tenet", parent))?.id, parent);
  const found = await campaignChildAt(options.cwd, event.base, event.run.head, "tenet");
  assert.deepEqual(found, { work: child, parent, target: "svc-a", paths: ["services/a.ts"], configChanged: true });
  const direct = await coverage(options, records, event.base, event.run.head);
  assert.equal(direct?.configChanged, true);
  assert.equal(direct?.inheritance.inherited, false);
});

test("a different campaign folder is not mistaken for a child campaign config edit", async (t) => {
  const other = "CP-1999";
  const folder = "renamed-unrelated";
  const filename = `tenet/packets/${folder}/campaign.yaml`;
  const { event, options } = await fixture(t, "services/a.ts", true, "verify", {
    parentFolder: "renamed-campaign",
    baseFiles: {
      [`tenet/packets/${folder}/packet.yaml`]: packet(other, "Unrelated campaign"),
      [filename]: "targets: [svc-z]\nscope: [services/**]\n",
    },
    childFiles: { [filename]: "targets: [svc-z]\nscope: [services/**]\n# edited\n" },
  });
  const found = await campaignChildAt(options.cwd, event.base, event.run.head, "tenet");
  assert.equal(found?.configChanged, false);
  assert.deepEqual(found?.paths, ["services/a.ts"]);
});

test("an ordinary verified project without a campaign makes zero pullRequestCommitters calls", async (t) => {
  const { event, deps, options } = await fixture(t, "services/a.ts", false, "verify", { noCampaign: true });
  const calls: number[] = [];
  options.forge.pullRequestCommitters = async (number) => { calls.push(number); return ["Bot"]; };
  const result = await record(event, deps, options);
  assert.equal(result.wrote, true);
  assert.deepEqual(calls, []);
  assert.ok(!result.card.why.some(({ text }) => text.includes("campaign approval:")), JSON.stringify(result.card.why));
});

test("a halted campaign never grants recorder approval to a child", async (t) => {
  for (const failure of ["cancelled", "blocked"] as const) {
    await t.test(failure, async (t) => {
      const failed = "CP-1002";
      const failedPacket = packet(failed, "Failed child", true).replace("status: active",
        failure === "cancelled" ? "status: cancelled" : "status: active\nendpoint: blocked");
      const { event, deps, options, records } = await fixture(t, "services/a.ts", true, "verify", {
        baseFiles: { [`tenet/packets/${failed}-failed/packet.yaml`]: failedPacket },
      });
      const campaign = await campaignAt(options.cwd, event.base, "tenet", parent);
      assert.ok(campaign);
      const direct = await coverage(options, records, event.base, event.run.head);
      assert.equal(direct?.inheritance.inherited, false);
      if (direct?.inheritance.inherited === false) assert.match(direct.inheritance.reason, /halt/i);
      const result = await record(event, deps, options);
      assert.equal(result.wrote, true);
      assert.ok(result.card.why.some(({ text }) => /campaign approval:.*halt/i.test(text)), JSON.stringify(result.card.why));
      assert.ok(!result.card.why.some(({ text }) => text === "campaign approval: inherited"), JSON.stringify(result.card.why));
    });
  }
});

test("an excluded campaign target never inherits and is never asked for", async (t) => {
  const config = ["targets: [svc-a]", "excluded: [{target: svc-a, reason: deferred}]", "scope: [services/**]",
    "stop: {failed: 1}", ""].join("\n");
  const { event, options, records } = await fixture(t, "services/a.ts", true, "verify",
    { baseFiles: { [`tenet/packets/${parent}-parent/campaign.yaml`]: config } });
  const found = await coverage(options, records, event.base, event.run.head);
  assert.deepEqual(found?.inheritance, { inherited: false, reason: "target-outside" });
  assert.equal(campaignRequestEligible(found!, []), false);
});

test("a child names its target in campaign_target, which the packet schema allows", async (t) => {
  const named = packet(child, "Campaign child", true);
  assert.match(named, /^campaign_target: svc-a$/m);
  const { event, options } = await fixture(t, "services/a.ts", false);
  assert.equal((await campaignChildAt(options.cwd, event.base, event.run.head, "tenet"))?.target, "svc-a");
  const schema = JSON.parse(await readFile("kit/schemas/packet.json", "utf8"));
  assert.equal(schema.properties.campaign_target?.type, "string");
});

test("a campaign state change is kept when an approved policy change is also in the card", async (t) => {
  const tenet = ["standard: 0.1.1", "level: verify",
    "owners: [{id: Owner, name: Owner, forge_accounts: [Ana]}]", "paths: {records: tenet}", "specs: {id_prefix: R}",
    "health: {indicators: {}}", "checks:", "  unit: {run: 'node -e 0', report: junit, report_from: stdout}", ""].join("\n");
  const { event, deps, options, records } = await fixture(t, "services/a.ts", false, "verify",
    { baseFiles: { "tenet.yaml": tenet } });
  const first = await record(event, deps, options);
  const approved = { id: "policy-change", kind: "approve", name: "change-policy", target: "health-ratchet",
    evaluation_id: first.card.evaluation_id, request_id: "sha256:" + "e".repeat(64), subject: { kind: "change", digest: decisionRevision(event.run.head) },
    actor: "Ana", proof: { strength: "forge-verified", via: "reply", policy_revision: decisionRevision(event.base) } };
  const key = sha256(jcs(approved));
  await writeCampaignFiles(records, { [`observations/pr-1/${key}.json`]: jcs({ kind: "decision-observation",
    schema_version: 1, data: { repository, pr: 1, source_kind: "issue_comment", decision: approved,
      observation: { forge_source_id: key, created_at: at, content_digest: `sha256:${key}` }, findings: [] } }) + "\n" });
  const second = await record(event, deps, options);
  assert.equal(second.wrote, true, JSON.stringify(second.card.why));
  const campaign = campaignAnswer(event.base);
  const answer = sha256(jcs(campaign));
  await writeCampaignFiles(records, { [`decisions/${answer}.json`]: jcs(campaign) + "\n",
    [`observations/pr-1/${answer}.json`]: jcs({ kind: "decision-observation", schema_version: 1, data: { repository,
      pr: 1, source_kind: "issue_comment", decision: campaign, observation: { forge_source_id: answer, created_at: at,
        content_digest: `sha256:${answer}` }, findings: [] } }) + "\n" });
  const third = await record(event, deps, options);
  assert.ok(third.card.why.some(({ text }) => text.includes("campaign approval: inherited")), JSON.stringify(third.card.why));
  assert.equal(third.wrote, true, JSON.stringify(third));
  assert.notEqual((await records.read(["proof/pr-1/latest"])).files["proof/pr-1/latest"], undefined);
  assert.ok((await records.read(["proof/pr-1/latest"])).files["proof/pr-1/latest"]!.includes(third.card.evaluation_id));
});

/** Approve the campaign through the recorder's own request, merge child 1, then record child 2 on the new base. */
async function secondChild(t: TestContext, between: (repo: Awaited<ReturnType<typeof tmpRepo>>) => Promise<void>,
  digestAtAnswer = true) {
  const { event, deps, options, records, repo } = await fixture(t, "services/a.ts", false);
  const posted: string[] = [];
  Object.assign(options.forge, { postDecisionRequest: async (_pr: number, text: string) => {
    posted.push(text);
    return { visible_source_id: String(posted.length), presented_at: at };
  } });
  const first = await record(event, deps, options);
  const answer = await persistDecisionAnswer({ pr: 1, store: records,
    current: { evaluation_id: first.card.evaluation_id, commit: event.run.head },
    ...(digestAtAnswer ? { policyDigest: await policyDigestAt(options.cwd, event.base) } : {}),
    event: { kind: "issue_comment", repository, source_id: "2", content_digest: "sha256:" + "b".repeat(64),
      created_at: "2026-12-23T00:00:01Z", actor_login: "Ana", body: `/tenet approve @${first.card.evaluation_id}` } });
  assert.equal(answer.result.decision?.name, "campaign-approval");

  // Child 1 is merged; whatever else lands on the target comes after it.
  repo.git(["checkout", "-qB", baseBranch, event.run.head]);
  await between(repo);
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "after child 1", "--allow-empty"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["checkout", "-qb", "fixture/child-2"]);
  await repo.write("tenet/packets/CP-1002-child/packet.yaml", packet("CP-1002", "Second child", true));
  await repo.write("services/b.ts", "export const value = 2;\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "second child"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["push", "--quiet", "origin", `${base}:refs/heads/${baseBranch}`, `${head}:refs/pull/2/head`,
    `${head}:refs/pull/2/merge`]);
  const run = { ...event.run, id: "43", head };
  const pull = { number: 2, head, base, body, author: "Bot" };
  Object.assign(options.forge, { findPullRequests: async () => [pull], getPullRequest: async () => pull,
    latestRun: async () => run,
    downloadBundles: async () => ({ total: 1, missing: 0, bundles: [bundle(head, base)] }) });
  const second = await record({ ...event, base, run }, deps, options);
  return { why: second.card.why.map(({ text }) => text).filter((text) => text.includes("campaign approval:")) };
}

test("a campaign approval still covers child 2 after child 1 is merged", async (t) => {
  const { why } = await secondChild(t, async () => {});
  assert.ok(why.some((text) => text.includes("campaign approval: inherited")), JSON.stringify(why));
});

test("a campaign approval ends when tenet.yaml changes on the target", async (t) => {
  const { why } = await secondChild(t, async (repo) => {
    const current = await readFile(path.join(repo.path, "tenet.yaml"), "utf8");
    await repo.write("tenet.yaml", current + "# changed\n");
  });
  assert.ok(!why.some((text) => text.includes("campaign approval: inherited")), JSON.stringify(why));
});

test("a campaign approval ends when the campaign's targets or scope change", async (t) => {
  for (const lines of [["targets: [svc-a, svc-b]", "scope: [services/**]"], ["targets: [svc-a]", "scope: [services/**, more/**]"]]) {
    const { why } = await secondChild(t, async (repo) => {
      await repo.write(`tenet/packets/${parent}-parent/campaign.yaml`,
        [lines[0], "excluded: []", lines[1], "stop: {failed: 1}", ""].join("\n"));
    });
    assert.ok(!why.some((text) => text.includes("campaign approval: inherited")), JSON.stringify(why));
  }
});

test("a campaign approval filed without the recorder's policy digest covers nothing", async (t) => {
  const { why } = await secondChild(t, async () => {}, false);
  assert.ok(!why.some((text) => text.includes("campaign approval: inherited")), JSON.stringify(why));
});

test("two approvals of the same campaign still cover a child", async (t) => {
  const { event, options, records } = await fixture(t, "services/a.ts");
  const other = campaignAnswer(event.base, { id: "second-approval" });
  const key = sha256(jcs(other));
  await writeCampaignFiles(records, answerFiles(campaignRequest(event.base), other, key));
  const covered = await coverage(options, records, event.base, event.run.head);
  assert.equal(covered?.inheritance.inherited, true, JSON.stringify(covered?.inheritance));
});
