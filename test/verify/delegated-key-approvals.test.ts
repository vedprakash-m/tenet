import assert from "node:assert/strict";
import test from "node:test";
import { jcs, sha256 } from "../../dist/core/hash.js";
import { approvalsOwed } from "../../dist/verify/approvals-by-risk.js";
import { personPresentPayload } from "../../dist/verify/attest.js";
import { makeRequest, type DecisionAnswerEvent } from "../../dist/verify/decisions.js";
import { issueKeyChallenge } from "../../dist/verify/person-present.js";
import { GitRecords, persistDecisionAnswer, retainDecisionPresentation, retainDecisionRequest } from "../../dist/verify/records.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { securityKey, sshsig } from "./assure/sshsig.ts";

const repo = "fixture/project";
const event = (id: string, actor: string, body: string, at: string): DecisionAnswerEvent => ({
  kind: "issue_comment", repository: repo, source_id: id, actor_login: actor, body, created_at: at,
  content_digest: "sha256:" + sha256(body),
});

/** Alice holds the right and delegates it to Bob; both have their own security key. */
async function world(t: test.TestContext, strength: "forge-verified" | "person-present", lane = "careful") {
  const origin = await tmpRepo("join-key-origin");
  const checkout = await tmpRepo("join-key-checkout");
  t.after(async () => { await checkout.cleanup(); await origin.cleanup(); });
  origin.git(["commit", "--allow-empty", "-qm", "base"]);
  checkout.git(["remote", "add", "origin", origin.path]);
  await checkout.write("README.md", "fixture\n");
  checkout.git(["add", "."]);
  checkout.git(["commit", "-qm", "base"]);
  const base = checkout.git(["rev-parse", "HEAD"]).trim();
  await checkout.write("tenet/packets/CP-1234-test/packet.yaml", `id: CP-1234\nlane: ${lane}\n`);
  await checkout.write("tenet/packets/CP-1234-test/definition.md", "definition");
  await checkout.write("tenet/packets/CP-1234-test/criteria.json", "criteria");
  checkout.git(["add", "."]);
  checkout.git(["commit", "-qm", "packet"]);
  const head = checkout.git(["rev-parse", "HEAD"]).trim();
  const keys = { alice: securityKey(), bob: securityKey() };
  const owners = (["alice", "bob"] as const).map((id) => ({ id, forge_accounts: [id],
    keys: [{ public_key: keys[id].line, added: "2028-01-01" }] }));
  const carol = { id: "carol", forge_accounts: ["carol"], keys: [] };
  const policy = { level: "verify" as const, approvals: {}, owners: [...owners, carol], bots: [] };
  const store = new GitRecords(checkout.path);
  const request = makeRequest({
    repository: repo, work: "pr-7", target: "CP-1234", subject: { kind: "change", digest: "sha256:" + sha256("definition") },
    decision_kind: "approve", decision_name: "approve-definition", definition_digest: "sha256:" + sha256("definition"),
    criteria_digest: "sha256:" + sha256("criteria"), question: "Approve?", choices: [{ id: "3", label: "Approve" }],
    evaluation_id: "eval", policy_revision: "sha1:" + base, allowed_actors: ["alice"], expires_at: "2030-01-01T00:00:00Z",
  });
  assert.equal(await retainDecisionRequest(store, request, async () => {}), true);
  assert.equal(await retainDecisionPresentation(store, request, {
    request_id: request.request_id, repository: repo, work: "pr-7", evaluation_id: "eval", commit: head,
    presented_at: "2029-01-01T00:00:00Z", visible_source_id: "shown",
    proof: { owners, level: "verify", pr_author: "author", minimum_strength: strength },
  }, async () => {}), true);
  const answer = (id: string, actor: string, body: string, at: string) => persistDecisionAnswer({ pr: 7, store,
    current: { evaluation_id: "eval", commit: head }, event: event(id, actor, body, at), committers: ["other"], bots: [],
    wait: async () => {}, delegation: { policy, pr: { number: 7, head, base, author: "author" }, committers: ["other"] } });
  const grant = await answer("1", "alice", "/tenet delegate approve-definition bob 2029-12-01T00:00:00Z pr-7",
    "2029-01-01T00:01:00Z");
  assert.equal(grant.result.decision?.proof.strength, "forge-verified");
  const sign = async (id: string, actor: "alice" | "bob", at: string) => {
    const challenge = await issueKeyChallenge(store, request, actor, async () => {});
    assert.ok(challenge);
    const signature = sshsig(keys[actor], personPresentPayload(request as unknown as Record<string, unknown>, "3", actor, challenge));
    const body = `/tenet sign @eval\n${signature}`;
    return persistDecisionAnswer({ pr: 7, store, current: { evaluation_id: "eval", commit: head },
      event: { ...event(id, actor, body, at), content_digest: `sha256:${sha256(jcs({ body: signature }))}` },
      committers: ["other"], bots: [], wait: async () => {},
      delegation: { policy, pr: { number: 7, head, base, author: "author" }, committers: ["other"] } });
  };
  const owed = (...reviewers: string[]) => approvalsOwed({ policy, level: "verify", cwd: checkout.path, repository: repo, base,
    head, pr: { number: 7, author: "author" }, records: store, forge: { pullRequestCommitters: async () => ["other"], pullRequestReviews: async () =>
      reviewers.map((actor, index) => ({ id: String(900 + index), state: "APPROVED", commit: head, actor,
        submittedAt: `2029-01-01T00:1${index}:00Z`, contentDigest: "sha256:" + sha256(actor) })) } });
  return { store, answer, sign, owed };
}

test("a delegated answer never satisfies a decision that needs a security key", async (t) => {
  const { answer, sign, owed } = await world(t, "person-present");
  const reply = await answer("2", "bob", "/tenet approve @eval", "2029-01-01T00:02:00Z");
  assert.equal(reply.result.decision, null);
  const signed = await sign("3", "bob", "2029-01-01T00:03:00Z");
  assert.equal(signed.result.decision, null);
  assert.ok(signed.result.findings.some(({ code }) => code === "TN-DEC-ACTOR"));
  assert.match(await owed() ?? "", /It has 0\./u);
  const holder = await sign("4", "alice", "2029-01-01T00:04:00Z");
  assert.equal(holder.result.decision?.proof.strength, "person-present");
  assert.equal(await owed(), undefined);
});

test("where a reply is enough, a delegate's approval counts and needs its grant", async (t) => {
  const { store, answer, owed } = await world(t, "forge-verified");
  const reply = await answer("2", "bob", "/tenet approve @eval", "2029-01-01T00:02:00Z");
  assert.equal(reply.result.decision?.actor, "bob");
  assert.equal(await owed(), undefined);
  const read = store.readDecisions.bind(store);
  store.readDecisions = async (pr: number) => {
    const snapshot = await read(pr);
    return { ...snapshot, files: Object.fromEntries(Object.entries(snapshot.files)
      .filter(([name]) => !name.startsWith("decisions/delegations/"))) };
  };
  assert.match(await owed() ?? "", /It has 0\./u);
});

test("a delegate and the owner who gave them the right count as one person", async (t) => {
  const { answer, owed } = await world(t, "forge-verified", "deep");
  const reply = await answer("2", "bob", "/tenet approve @eval", "2029-01-01T00:02:00Z");
  assert.equal(reply.result.decision?.actor, "bob");
  assert.match(await owed("alice") ?? "", /It has 1 /u);
  assert.match(await owed("alice", "bob") ?? "", /It has 1 /u);
  assert.equal(await owed("carol"), undefined);
});
