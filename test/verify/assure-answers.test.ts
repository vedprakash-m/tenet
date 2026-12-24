// At `assure` an answer whose authorship cannot be checked is no approval (CP-0047), through the real records store.
import assert from "node:assert/strict";
import test from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { buildVerify } from "./build.ts";

buildVerify();
const { makeRequest } = await import("../../dist/verify/decisions.js");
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
  for (const facts of [{}, { committers: null, bots: [] }, { committers: [], bots: null }]) {
    const result = await reply("assure", facts);
    assert.equal(result.decision, null, JSON.stringify(facts));
    assert.equal(result.findings[0]?.code, "TN-GATE-UNKNOWN");
  }
  assert.equal((await reply("assure", { committers: [], bots: [] })).decision?.kind, "approve");
  assert.equal((await reply("verify", {})).decision?.kind, "approve");
});
