// At `assure` an answer whose authorship cannot be checked is no approval (CP-0047), through the real records store.
import assert from "node:assert/strict";
import test from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { buildVerify } from "./build.ts";

buildVerify();
const { makeRequest, recordAnswer } = await import("../../dist/verify/decisions.js");
const { GitHubForge } = await import("../../dist/verify/forge.js");
const { level: setLevel } = await import("../../dist/commands/level.js");
const { GitRecords, persistDecisionAnswer, retainDecisionPresentation, retainDecisionRequest } =
  await import("../../dist/verify/records.js");

const repository = "fixture/project";

test("a plain reply with unknown committers or bots approves nothing at assure; below assure nothing changes", async (t) => {
  const origin = await tmpRepo("assure-answers-origin");
  const repo = await tmpRepo("assure-answers-work");
  t.after(async () => { await repo.cleanup(); await origin.cleanup(); });
  origin.git(["init", "--bare", "--quiet", "remote.git"]);
  repo.git(["remote", "add", "origin", `${origin.path}/remote.git`]);
  const store = new GitRecords(repo.path);
  let replies = 0;
  const reply = async (level: "verify" | "assure", facts: { committers?: string[] | null; bots?: string[] | null }) => {
    replies += 1;
    const evaluation = `evaluation-${replies}`;
    const request = makeRequest({ repository, work: "pr-1", target: "tenet.yaml",
      subject: { kind: "commit", digest: `sha1:${"a".repeat(40)}` }, decision_kind: "approve", question: "Approve?",
      choices: [], evaluation_id: evaluation, policy_revision: `sha1:${"b".repeat(40)}`, allowed_actors: ["owner"] });
    assert.equal(await retainDecisionRequest(store, request, async () => {}), true);
    assert.equal(await retainDecisionPresentation(store, request, {
      request_id: request.request_id, repository, work: "pr-1", evaluation_id: evaluation, commit: "c".repeat(40),
      presented_at: "2029-01-01T09:00:00Z", visible_source_id: String(replies),
      proof: { owners: [{ id: "owner", forge_accounts: ["owner-login"] }], level, pr_author: "agent-bot",
        minimum_strength: "forge-verified" },
    }, async () => {}), true);
    const { result } = await persistDecisionAnswer({ pr: 1, store, level, wait: async () => {},
      current: { evaluation_id: evaluation, commit: "c".repeat(40) }, ...facts,
      event: { kind: "issue_comment", repository, source_id: String(replies), actor_login: "owner-login",
        created_at: "2029-01-01T10:00:00Z", body: `/tenet approve @${evaluation}`,
        content_digest: `sha256:${String(replies).repeat(64).slice(0, 64)}` } });
    return result;
  };
  for (const facts of [{ committers: null, bots: null }, { committers: null, bots: [] }, { committers: [], bots: null }]) {
    const result = await reply("assure", facts);
    assert.equal(result.decision, null, JSON.stringify(facts));
    assert.equal(result.findings[0]?.code, "TN-GATE-UNKNOWN");
  }
  assert.equal((await reply("assure", { committers: [], bots: [] })).decision?.kind, "approve");
  assert.equal((await reply("verify", {})).decision?.kind, "approve");
});

test("at assure a native review and a plain reply keep the committers and bots they were checked against", async (t) => {
  const origin = await tmpRepo("assure-kept-origin");
  const repo = await tmpRepo("assure-kept-work");
  t.after(async () => { await repo.cleanup(); await origin.cleanup(); });
  origin.git(["init", "--bare", "--quiet", "remote.git"]);
  repo.git(["remote", "add", "origin", `${origin.path}/remote.git`]);
  const store = new GitRecords(repo.path);
  let sent = 0;
  const answer = async (kind: "issue_comment" | "pull_request_review", facts: { committers: string[] | null; bots: string[] | null },
    kept: { committers?: string[]; bots?: string[] } = {}) => {
    sent += 1;
    const evaluation = `kept-${sent}`;
    const request = makeRequest({ repository, work: `pr-${sent}`, target: "tenet.yaml",
      subject: { kind: "commit", digest: `sha1:${"a".repeat(40)}` }, decision_kind: "approve", question: "Approve?",
      choices: [], evaluation_id: evaluation, policy_revision: `sha1:${"b".repeat(40)}`, allowed_actors: ["owner"] });
    assert.equal(await retainDecisionRequest(store, request, async () => {}), true);
    assert.equal(await retainDecisionPresentation(store, request, {
      request_id: request.request_id, repository, work: `pr-${sent}`, evaluation_id: evaluation, commit: "c".repeat(40),
      presented_at: "2029-01-01T09:00:00Z", visible_source_id: String(sent),
      proof: { owners: [{ id: "owner", forge_accounts: ["owner-login"] }], level: "assure", pr_author: "agent-bot",
        minimum_strength: "forge-verified", ...kept },
    }, async () => {}), true);
    const common = { repository, source_id: String(sent), actor_login: "owner-login", created_at: "2029-01-01T10:00:00Z",
      content_digest: `sha256:${String(sent).repeat(64).slice(0, 64)}` };
    const { result } = await persistDecisionAnswer({ pr: sent, store, level: "assure", wait: async () => {},
      current: { evaluation_id: evaluation, commit: "c".repeat(40) }, ...facts,
      event: kind === "issue_comment" ? { kind, ...common, body: `/tenet approve @${evaluation}` }
        : { kind, ...common, state: "APPROVED", reviewed_commit: "c".repeat(40), body: "" } as never });
    return result;
  };
  for (const kind of ["issue_comment", "pull_request_review"] as const) {
    const known = await answer(kind, { committers: ["alice"], bots: ["a-bot"] });
    assert.equal(known.decision?.kind, "approve", kind);
    assert.deepEqual([known.observation.committers, known.observation.bots], [["alice"], ["a-bot"]], kind);
    assert.equal((await answer(kind, { committers: null, bots: [] })).decision, null, kind);
    // What was known when the request was shown does not stand in for what cannot be read now.
    assert.equal((await answer(kind, { committers: null, bots: [] }, { committers: ["alice"], bots: [] })).decision, null, kind);
  }
});

test("at verify and assure a campaign pick labelled approve gets the self-approval check", () => {
  const request = makeRequest({ repository, work: "pr-1", target: "tenet/packets/CP-0001",
    subject: { kind: "commit", digest: `sha1:${"a".repeat(40)}` }, decision_kind: "approve", decision_name: "campaign-approval",
    question: "Approve?", choices: [{ id: "1", label: "stop" }, { id: "2", label: "approve" }], evaluation_id: "evaluation-1",
    policy_revision: `sha1:${"b".repeat(40)}`, allowed_actors: ["owner"], expires_at: "2030-01-01T00:00:00Z" });
  for (const level of ["verify", "assure"] as const) {
    for (const [pick, author, decided] of [["2", "owner-login", false], ["2", "other", true], ["1", "owner-login", true]] as const) {
      const answer = recordAnswer(request, { kind: "issue_comment", repository, source_id: "1", actor_login: "owner-login",
        created_at: "2029-01-01T10:00:00Z", body: `/tenet pick ${pick} @evaluation-1`, content_digest: `sha256:${"c".repeat(64)}` },
      { current_evaluation_id: "evaluation-1", current_tested_commit: "c".repeat(40), eligible_count: 1,
        presentation: { request_id: request.request_id, repository, work: "pr-1", evaluation_id: "evaluation-1",
          commit: "c".repeat(40), presented_at: "2029-01-01T09:00:00Z", visible_source_id: "1",
          proof: { owners: [{ id: "owner", forge_accounts: ["owner-login"] }], level, pr_author: author,
            committers: [], bots: [], minimum_strength: "forge-verified" } } });
      assert.equal(answer.decision !== null, decided, `${level} ${pick} ${author}`);
    }
  }
});

test("a commit without a linked account makes the committers unknown when every account is needed", async () => {
  const forge = new GitHubForge(repository, async () => ({ status: 200,
    data: [{ author: { login: "alice" }, committer: null }] }));
  assert.deepEqual(await forge.pullRequestCommitters(1), ["alice"], "as before");
  await assert.rejects(forge.pullRequestCommitters(1, true), /linked account/u);
});

test("tenet level assure refuses a key type that only looks like a security key", async (t) => {
  const repo = await tmpRepo("assure-key-type");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", ["standard: ~0.1", "level: verify", "holdout: {mode: external, check: hidden-cases, app: 4242}",
    "owners:", "  - {id: owner, name: Owner, forge_accounts: [owner-login], keys: [{public_key: sk-not-a-real-key AAAA, added: \"2028-01-01\"}]}", ""].join("\n"));
  await assert.rejects(setLevel("assure", { cwd: repo.path }), /security key/u);
});
