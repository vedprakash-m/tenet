import assert from "node:assert/strict";
import { test } from "node:test";
import { tmpRepo, type TemporaryRepository } from "../helpers/tmpRepo.ts";
import { buildVerify, emptyDeps } from "./build.ts";
import { packageVersion } from "../helpers/packageVersion.ts";

buildVerify();
const { record } = await import("../../dist/verify/record.js");
const { definitionSubject } = await import("../../dist/verify/approval.js");
const { sha256 } = await import("../../dist/core/hash.js");

const repository = "fixture/checkout";
const at = "2026-11-23T10:00:00Z";
const definition = "## Acceptance\nImplements: R-1\n- [AB-1] returns a greeting\n";
const criteria = JSON.stringify({ schema_version: 1, work: "CP-0001", implements: ["R-1"],
  acceptance: [{ id: "AB-1", text: "returns a greeting", class: "behavior", methods: ["test"],
    pass_rule: "binary", test_ids: ["AB-1"] }] }) + "\n";
const policy = { level: "observe", specs: { id_prefix: "R" }, paths: { records: "tenet" }, checks: { unit: { report: "junit" } },
  owners: [{ id: "owner", name: "Owner", forge_accounts: ["ved"] }] };
const folder = "tenet/packets/CP-0001-greeting";

function memoryStore() {
  const files: Record<string, string> = {};
  let version = 0;
  const snapshot = async () => ({ tip: String(version), files: { ...files } });
  return {
    files, read: snapshot, readDecisions: snapshot,
    write: async (seen: { tip: string }, changed: Record<string, string>) => {
      if (seen.tip !== String(version)) return false;
      Object.assign(files, changed);
      version += 1;
      return true;
    },
  };
}

const eventId = (index: number) => "01ARZ3NDEKTSV4RRFFQ69G5FA" + index;

function gate(index: number, verdict: string, text = definition, disposition = "blocks") {
  return JSON.stringify({ id: eventId(index), prev: [], type: "gate", work: "CP-0001", time: at, by: "runner",
    data: { station: "define", verdict, disposition,
      subject: definitionSubject("sha256:" + sha256(Buffer.from(text)), "sha256:" + sha256(Buffer.from(criteria))) } }) + "\n";
}

async function fixture(lane = "careful", stage = "define") {
  const repo = await tmpRepo("definition-approval");
  await repo.write("README.md", "baseline\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write(`${folder}/packet.yaml`, `id: CP-0001\ntitle: Greeting\ntype: feature\nlane: ${lane}\nstage: ${stage}\n`);
  await repo.write(`${folder}/definition.md`, definition);
  await repo.write(`${folder}/criteria.json`, criteria);
  return { repo, base };
}

function commit(repo: TemporaryRepository) {
  repo.git(["add", "."]); repo.git(["commit", "-qm", "work"]);
  return repo.git(["rev-parse", "HEAD"]).trim();
}

function recorder(repo: TemporaryRepository, base: string, author = "agent-bot") {
  const posted: string[] = [];
  const records = memoryStore();
  const run = (head: string) => {
    const workflow = { id: "42", attempt: 1, workflow: "Tenet tests", head, repository, startedAt: at };
    const pull = { number: 1, head, base, body: definition, author };
    return record({ kind: "workflow_run", repository, run: workflow, base },
      { ...emptyDeps, policy: async () => policy, verifyLock: async () => {} }, {
        cwd: repo.path, now: () => new Date(at), version: packageVersion, render: () => "card",
        checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
        policyBlob: async () => base, previousBase: async () => base, waitForRetry: async () => {}, records,
        forge: {
          findPullRequests: async () => [pull], getPullRequest: async () => pull, latestRun: async () => workflow,
          downloadBundles: async () => ({ total: 1, missing: 1, bundles: [] }), upsertCheckRun: async () => {},
          postDecisionRequest: async (_number: number, markdown: string) => {
            posted.push(markdown);
            return { visible_source_id: String(posted.length), presented_at: at };
          },
        },
      });
  };
  const requests = () => Object.entries(records.files).filter(([name]) => name.startsWith("decisions/requests/"))
    .map(([, bytes]) => JSON.parse(bytes));
  return { run, posted, records, requests };
}

test("a reviewed definition gets one approve-definition request bound to both digests", async () => {
  const { repo, base } = await fixture();
  try {
    await repo.write(`${folder}/events/${eventId(0)}.json`, gate(0, "advance"));
    const head = commit(repo);
    const recorded = recorder(repo, base);
    await recorded.run(head);
    await recorded.run(head);
    assert.equal(recorded.posted.length, 1);
    const [request] = recorded.requests();
    assert.equal(request.decision_name, "approve-definition");
    assert.equal(request.decision_kind, "approve");
    assert.equal(request.work, "pr-1");
    assert.equal(request.target, "CP-0001");
    assert.equal(request.definition_digest, "sha256:" + sha256(Buffer.from(definition)));
    assert.equal(request.criteria_digest, "sha256:" + sha256(Buffer.from(criteria)));
    assert.deepEqual(request.allowed_actors, ["owner"]);
    assert.equal(request.expires_at, undefined);
    assert.doesNotMatch(recorded.posted[0]!, /expires/);
    assert.match(recorded.posted[0]!, /\/tenet approve @/);
    assert.match(recorded.posted[0]!, new RegExp(request.definition_digest));
    assert.match(recorded.posted[0]!, /1\. stop\n- 2\. revise\n- 3\. approve[\s\S]*tenet pick <n>/);
    assert.ok(Object.keys(recorded.records.files).some((name) => name.startsWith("decisions/presentations/")));
  } finally { await repo.cleanup(); }
});

test("a changed definition gets a new request", async () => {
  const { repo, base } = await fixture();
  try {
    await repo.write(`${folder}/events/${eventId(0)}.json`, gate(0, "advance"));
    const recorded = recorder(repo, base);
    await recorded.run(commit(repo));
    const changed = definition + "- [AB-2] rejects an empty name\n";
    await repo.write(`${folder}/definition.md`, changed);
    await recorded.run(commit(repo));
    assert.equal(recorded.posted.length, 1, "the changed definition has not been reviewed");
    await repo.write(`${folder}/events/${eventId(1)}.json`, gate(1, "advance", changed));
    await recorded.run(commit(repo));
    assert.equal(recorded.posted.length, 2);
    assert.equal(new Set(recorded.requests().map((item) => item.definition_digest)).size, 2);
  } finally { await repo.cleanup(); }
});

test("no request before the review routes to approve", async () => {
  for (const [name, lane, stage, gates] of [
    ["no review recorded", "careful", "define", []],
    ["quick lane", "quick", "define", ["advance"]],
    ["another station", "careful", "build", ["advance"]],
    ["refused with rounds left", "careful", "define", ["refuse", "refuse", "refuse", "refuse"]],
    ["approved earlier, then refused", "careful", "define", ["advance", "refuse"]],
  ] as const) {
    const { repo, base } = await fixture(lane, stage);
    try {
      for (const [index, verdict] of gates.entries()) await repo.write(`${folder}/events/${eventId(index)}.json`, gate(index, verdict));
      const recorded = recorder(repo, base);
      await recorded.run(commit(repo));
      assert.equal(recorded.posted.length, 0, name);
    } finally { await repo.cleanup(); }
  }
});

test("the request is made when the review rounds run out", async () => {
  const { repo, base } = await fixture("deep");
  try {
    for (let index = 0; index < 5; index += 1) await repo.write(`${folder}/events/${eventId(index)}.json`, gate(index, "refuse"));
    const recorded = recorder(repo, base);
    await recorded.run(commit(repo));
    assert.equal(recorded.posted.length, 1);
  } finally { await repo.cleanup(); }
});

const { makeRequest, recordAnswer } = await import("../../dist/verify/decisions.js");

/** One answer to an approve-definition request, at `verify`, on a pull request that `author` opened. */
function answer(body: string, login: string, author: string, extra: Record<string, unknown> = {}, native = false) {
  const digest = "sha256:" + "a".repeat(64);
  const request = makeRequest({ repository, work: "pr-1", target: "CP-0001", subject: { kind: "definition", digest },
    decision_kind: "approve", decision_name: "approve-definition", definition_digest: digest, criteria_digest: digest,
    question: "Approve?", choices: [{ id: "1", label: "stop" }, { id: "3", label: "approve" }], evaluation_id: "e1",
    policy_revision: "sha1:" + "b".repeat(40), allowed_actors: ["owner"] });
  return recordAnswer(request, { repository, source_id: "1", content_digest: digest, created_at: at, actor_login: login,
    ...(native ? { kind: "pull_request_review" as const, state: "APPROVED", reviewed_commit: "c" } :
      { kind: "issue_comment" as const, body }) }, {
    current_evaluation_id: "e1", current_tested_commit: "c", eligible_count: 1,
    presentation: { request_id: request.request_id, repository, work: "pr-1", evaluation_id: "e1", commit: "c",
      presented_at: at, visible_source_id: "1", proof: { owners: policy.owners, level: "verify", pr_author: author,
        minimum_strength: "forge-verified", ...extra } } as never,
  });
}

test("pick 3 is self-approval just as approve is, and GitHub logins are compared without case", () => {
  for (const [body, login, author] of [["/tenet pick 3", "ved", "ved"], ["/tenet approve", "Ved", "VED"]] as const) {
    const result = answer(body, login, author);
    assert.equal(result.decision, null, body);
    assert.equal(result.findings[0]?.code, "TN-DEC-SELF-VERIFY", body);
  }
  assert.equal(answer("/tenet pick 1", "ved", "ved").decision?.kind, "choose", "stopping your own work is allowed");
  assert.equal(answer("/tenet approve", "VED", "agent-bot").decision?.kind, "approve");
});

test("Bob's native review is not an answer to this request but can still count toward approvals", () => {
  const result = answer("", "bob", "agent-bot", { owners: [
    { id: "owner", forge_accounts: ["ved"] }, { id: "bob", forge_accounts: ["bob"] },
  ] }, true);
  assert.equal(result.decision, null);
  assert.equal(result.findings[0]?.code, "TN-DEC-ACTOR");
  assert.match(result.findings[0]?.message ?? "", /not among the people asked for this request/i);
  assert.match(result.findings[0]?.message ?? "", /eligible review of the latest commit can still count toward the number of approvals/i);
});

test("an agent session on the Owner's account is recognised whatever the case of the login", async () => {
  const { repo, base } = await fixture();
  try {
    await repo.write(`${folder}/events/${eventId(0)}.json`, gate(0, "advance"));
    const recorded = recorder(repo, base, "VED");
    await recorded.run(commit(repo));
    const presentation = Object.entries(recorded.records.files).find(([name]) => name.startsWith("decisions/presentations/"));
    assert.equal(JSON.parse(presentation![1]).proof.agent_session_owner, "owner");
  } finally { await repo.cleanup(); }
});
