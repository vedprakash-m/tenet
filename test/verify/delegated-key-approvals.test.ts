import assert from "node:assert/strict";
import test from "node:test";
import { jcs, sha256 } from "../../dist/core/hash.js";
import { approvalsOwed } from "../../dist/verify/approvals-by-risk.js";
import { personPresentPayload } from "../../dist/verify/attest.js";
import { delegationGiverAccount, storedDelegationAllows } from "../../dist/verify/delegation-replies.js";
import { policyDigestAt } from "../../dist/verify/policy-digest.js";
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
async function world(t: test.TestContext, strength: "forge-verified" | "person-present", lane = "careful", work = "pr-7") {
  const origin = await tmpRepo("join-key-origin");
  const checkout = await tmpRepo("join-key-checkout");
  t.after(async () => { await checkout.cleanup(); await origin.cleanup(); });
  origin.git(["commit", "--allow-empty", "-qm", "base"]);
  checkout.git(["remote", "add", "origin", origin.path]);
  await checkout.write("README.md", "fixture\n");
  await checkout.write("tenet.yaml", "standard: 0.1.1\nlevel: verify\n");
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
  const policyDigest = await policyDigestAt(checkout.path, base);
  const answer = (id: string, actor: string, body: string, at: string) => persistDecisionAnswer({ pr: 7, store,
    current: { evaluation_id: "eval", commit: head }, event: event(id, actor, body, at), committers: ["other"], bots: [],
    wait: async () => {}, delegation: { policy, policyDigest, pr: { number: 7, head, base, author: "author" }, committers: ["other"] } });
  const grant = await answer("1", "alice", "/tenet delegate approve-definition bob 2029-12-01T00:00:00Z " + work,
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
      delegation: { policy, policyDigest, pr: { number: 7, head, base, author: "author" }, committers: ["other"] } });
  };
  /** Merge one more change into the target branch: the new base, with the pull request's commit on top. */
  const merge = async (name: string, contents: string) => {
    checkout.git(["checkout", "-q", "--detach", target]);
    await checkout.write(name, contents);
    checkout.git(["add", "."]);
    checkout.git(["commit", "-qm", "merged"]);
    target = checkout.git(["rev-parse", "HEAD"]).trim();
    return target;
  };
  let target = base;
  const owedAt = (at: string, ...reviewers: string[]) => approvalsOwed({ policy, level: "verify", cwd: checkout.path, repository: repo, base: at,
    head, pr: { number: 7, author: "author" }, records: store, forge: { pullRequestCommitters: async () => ["other"], pullRequestReviews: async () =>
      reviewers.map((actor, index) => ({ id: String(900 + index), state: "APPROVED", commit: head, actor,
        submittedAt: `2029-01-01T00:1${index}:00Z`, contentDigest: "sha256:" + sha256(actor) })) } });
  const owed = (...reviewers: string[]) => owedAt(base, ...reviewers);
  return { store, answer, sign, owed, owedAt, merge, checkout, policy, base, head, grant };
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

/** What each reader of a grant says when the target branch stands at `commit`. */
async function readers(w: Awaited<ReturnType<typeof world>>, commit: string) {
  const reply = await w.answer("2", "bob", "/tenet approve @eval", "2029-01-01T00:02:00Z");
  const files = Object.entries({ ...(await w.store.readDecisions(7)).files, ...(await w.store.readDelegations()).files });
  const digest = await policyDigestAt(w.checkout.path, commit);
  const decision = reply.result.decision;
  return {
    owed: await w.owedAt(commit),
    stored: decision ? storedDelegationAllows(files, repo, "approve-definition", "pr-7", digest, ["alice"], decision,
      Date.parse("2029-01-01T00:02:00Z")) : false,
    health: decision ? delegationGiverAccount(files, repo, 7, decision, "2029-01-01T00:02:00Z", {
      policyRevision: decision.proof.policy_revision, policyDigest: digest, owners: w.policy.owners, author: "author",
      committers: ["other"], bots: [],
    }) : undefined,
  };
}

test("a grant for all work outlasts an unrelated merge, in every reader", async (t) => {
  const w = await world(t, "forge-verified", "careful", "*");
  const moved = await w.merge("docs/other.md", "unrelated\n");
  assert.deepEqual(await readers(w, moved), { owed: undefined, stored: true, health: "alice" });
});

test("a grant ends with the content of tenet.yaml", async (t) => {
  const w = await world(t, "forge-verified", "careful", "*");
  const moved = await w.merge("tenet.yaml", "standard: 0.1.1\nlevel: assure\n");
  const found = await readers(w, moved);
  assert.match(found.owed ?? "", /It has 0\./u);
  assert.equal(found.stored, false);
  assert.equal(found.health, undefined);
});

test("a policy that cannot be read, when granting or when reading, grants nothing", async (t) => {
  const w = await world(t, "forge-verified", "careful", "*");
  assert.equal(await policyDigestAt(w.checkout.path, "f".repeat(40)), undefined);
  const found = await readers(w, "f".repeat(40));
  assert.equal(found.stored, false);
  assert.equal(found.health, undefined);
  const ungrantable = await persistDecisionAnswer({ pr: 7, store: w.store, current: { evaluation_id: "eval", commit: w.head },
    event: event("9", "alice", "/tenet delegate approve-definition carol 2029-12-01T00:00:00Z *", "2029-01-01T00:05:00Z"),
    wait: async () => {}, delegation: { policy: w.policy, pr: { number: 7, head: w.head, base: w.base, author: "author" }, committers: ["other"] } });
  const files = Object.entries((await w.store.readDelegations()).files);
  assert.equal(storedDelegationAllows(files, repo, "approve-definition", "pr-7", await policyDigestAt(w.checkout.path, w.base), ["alice"],
    { ...ungrantable.result.decision, actor: "carol", "x-delegation": ungrantable.result.decision?.id, "x-delegation-authorship": true },
    Date.parse("2029-01-01T00:06:00Z")), false);
});
