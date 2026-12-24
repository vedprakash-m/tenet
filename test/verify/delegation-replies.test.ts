import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { sha256 } from "../../dist/core/hash.js";
import { makeRequest, parseDecisionReply, type DecisionAnswerEvent } from "../../dist/verify/decisions.js";
import { GitRecords, persistDecisionAnswer, retainDecisionPresentation, retainDecisionRequest } from "../../dist/verify/records.js";
import { policyDigestAt } from "../../dist/verify/policy-digest.js";
import { delegationActors, delegationGiverAccount, storedDelegationAllows } from "../../dist/verify/delegation-replies.js";
import { recordedHealthDecisions } from "../../dist/verify/health-record.js";
import { canDelegate, delegatedActors } from "../../dist/verify/delegation.js";
import { definitionAnswer } from "../../dist/work/approvals.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const repo = "fixture/project";
const policy = {
  level: "verify" as const,
  owners: [{ id: "alice", forge_accounts: ["Alice"] }, { id: "bob", forge_accounts: ["Bob"] }],
  bots: [],
};
const event = (id: string, actor: string, body: string, at: string): DecisionAnswerEvent => ({
  kind: "issue_comment", repository: repo, source_id: id, actor_login: actor, body, created_at: at,
  content_digest: "sha256:" + sha256(body),
});

test("[AB-3] the local definition reader applies a filed delegated approval from real records", async (t) => {
  const checkout = await tmpRepo("b1-delegation-reader");
  const origin = await tmpRepo("b1-delegation-reader-origin");
  t.after(checkout.cleanup);
  t.after(origin.cleanup);
  const bare = path.join(origin.path, "records.git");
  origin.git(["init", "--bare", bare]);
  await checkout.write("README.md", "fixture\n");
  await checkout.write("tenet.yaml", "standard: 0.1.1\nlevel: verify\n");
  checkout.git(["add", "."]);
  checkout.git(["commit", "-qm", "fixture"]);
  const head = checkout.git(["rev-parse", "HEAD"]).trim();
  const revision = "sha1:" + head;
  checkout.git(["update-ref", "refs/remotes/origin/main", head]);
  const policyDigest = await policyDigestAt(checkout.path, head);
  checkout.git(["config", `url.${bare}.insteadOf`, "https://github.com/fixture/project.git"]);
  checkout.git(["remote", "add", "origin", "https://github.com/fixture/project.git"]);
  const directory = path.join(checkout.path, "tenet/packets/CP-1234-test");
  await checkout.write("tenet/packets/CP-1234-test/definition.md", "definition");
  await checkout.write("tenet/packets/CP-1234-test/criteria.json", "criteria");
  const identity = { cwd: checkout.path, directory, packet: { id: "CP-1234", title: "test", type: "feature" as const,
    stage: "define" as const, status: "active" as const, history: [] } };
  const store = new GitRecords(checkout.path);
  const request = makeRequest({
    repository: repo, work: "pr-8", target: "CP-1234", subject: { kind: "change", digest: "sha256:" + sha256("definition") },
    decision_kind: "approve", decision_name: "approve-definition", definition_digest: "sha256:" + sha256("definition"),
    criteria_digest: "sha256:" + sha256("criteria"), question: "Approve?", choices: [{ id: "3", label: "Approve" }],
    evaluation_id: "eval8", policy_revision: revision, allowed_actors: ["alice"],
  });
  assert.equal(await retainDecisionRequest(store, request, async () => {}), true);
  assert.equal(await retainDecisionPresentation(store, request, {
    request_id: request.request_id, repository: repo, work: "pr-8", evaluation_id: "eval8", commit: head,
    presented_at: "2026-12-24T10:01:00Z", visible_source_id: "108",
    proof: { owners: policy.owners, level: "verify", pr_author: "author", minimum_strength: "forge-verified" },
  }, async () => {}), true);
  const context = { policy, policyDigest, pr: { number: 8, head, base: head, author: "author" }, committers: ["other"] };
  const current = { evaluation_id: "eval8", commit: head };
  await persistDecisionAnswer({ pr: 8, store, current, event: event("10", "Alice",
    "/tenet delegate approve-definition bob 2026-12-24T12:00:00Z pr-8", "2026-12-24T10:00:00Z"), delegation: context });
  const answer = await persistDecisionAnswer({ pr: 8, store, current, event: event("11", "Bob",
    "/tenet approve @eval8", "2026-12-24T10:02:00Z"), delegation: context });
  assert.equal(answer.result.decision?.actor, "bob");
  assert.ok(answer.result.decision?.["x-delegation"]);
  assert.equal(answer.result.decision?.["x-delegation-authorship"], true);
  checkout.git(["fetch", "-q", "--no-tags", "origin", "+refs/tenet/records:refs/tenet/records"]);
  const files = checkout.git(["ls-tree", "-r", "--name-only", "-z", "refs/tenet/records"]).split("\0").filter(Boolean);
  const global = await store.readDelegations();
  assert.equal(storedDelegationAllows(Object.entries(global.files), repo, "approve-definition", "pr-8", policyDigest, ["alice"],
    answer.result.decision as unknown as Record<string, unknown>, Date.parse("2026-12-24T10:02:00Z")), true);
  assert.ok(files.some((name) => name.startsWith("decisions/delegations/")));
  assert.equal((await definitionAnswer(identity, [])).verdict, "approve");
});

test("[AB-1] delegation and revocation replies parse only the exact command grammar", () => {
  assert.deepEqual(parseDecisionReply("/tenet delegate approve-definition bob 2026-12-24T12:00:00Z pr-7"),
    { kind: "delegate", decision: "approve-definition", owner: "bob", expiry: "2026-12-24T12:00:00Z", work: "pr-7" });
  assert.deepEqual(parseDecisionReply("/tenet revoke sha256:abc"), { kind: "revoke", id: "sha256:abc" });
  assert.equal(parseDecisionReply("/tenet delegate approve-definition bob tomorrow pr-7"), null);
  assert.equal(parseDecisionReply("/tenet revoke"), null);
});

test("[AB-2] real recorder and GitRecords grant, apply and revoke a delegation without changing ordinary answers", async (t) => {
  const checkout = await tmpRepo("b1-delegation");
  const origin = await tmpRepo("b1-delegation-origin");
  t.after(checkout.cleanup);
  t.after(origin.cleanup);
  const bare = path.join(origin.path, "records.git");
  origin.git(["init", "--bare", bare]);
  await checkout.write("README.md", "fixture\n");
  checkout.git(["add", "."]);
  checkout.git(["commit", "-qm", "fixture"]);
  checkout.git(["remote", "add", "origin", bare]);
  const head = checkout.git(["rev-parse", "HEAD"]).trim();
  const revision = "sha1:" + head;
  const store = new GitRecords(checkout.path);
  const request = makeRequest({
    repository: repo, work: "pr-7", target: "CP-1234", subject: { kind: "change", digest: revision },
    decision_kind: "approve", decision_name: "approve-definition", definition_digest: "sha256:" + sha256("definition"),
    criteria_digest: "sha256:" + sha256("criteria"), question: "Approve?", choices: [{ id: "3", label: "Approve" }],
    evaluation_id: "eval", policy_revision: revision, allowed_actors: ["alice"],
  });
  assert.equal(await retainDecisionRequest(store, request, async () => {}), true);
  assert.equal(await retainDecisionPresentation(store, request, {
    request_id: request.request_id, repository: repo, work: "pr-7", evaluation_id: "eval", commit: head,
    presented_at: "2026-12-24T10:01:00Z", visible_source_id: "100",
    proof: { owners: policy.owners, level: "verify", pr_author: "author", minimum_strength: "forge-verified" },
  }, async () => {}), true);
  const context = { policy, policyDigest: revision, pr: { number: 7, head, base: head, author: "author" }, committers: ["other"] };
  const current = { evaluation_id: "eval", commit: head };
  const holder = await persistDecisionAnswer({ pr: 7, store, current, event: event("0", "Alice",
    "/tenet approve @eval", "2026-12-24T10:01:30Z") });
  assert.equal(holder.result.decision?.actor, "alice");
  const protectedGrant = await persistDecisionAnswer({ pr: 7, store, current, event: event("9", "Alice",
    "/tenet delegate change-policy bob 2026-12-24T12:00:00Z pr-7", "2026-12-24T10:01:40Z"), delegation: context });
  assert.equal(protectedGrant.kept, false);
  assert.equal(protectedGrant.result.decision, null);
  assert.ok(protectedGrant.result.findings.some(({ code }) => code === "TN-DEC-ACTOR"));
  const campaignGrant = await persistDecisionAnswer({ pr: 7, store, current, event: event("13", "Alice",
    "/tenet delegate campaign-approval bob 2026-12-24T12:00:00Z pr-7", "2026-12-24T10:01:41Z"), delegation: context });
  assert.equal(campaignGrant.kept, false);
  assert.equal(campaignGrant.result.decision, null);
  assert.ok(campaignGrant.result.findings.some(({ code }) => code === "TN-DEC-ACTOR"));
  const grant = await persistDecisionAnswer({ pr: 7, store, current, event: event("1", "Alice",
    "/tenet delegate approve-definition bob 2026-12-24T12:00:00Z pr-7", "2026-12-24T10:00:00Z"), delegation: context });
  assert.equal(grant.kept, true);
  assert.equal(grant.result.decision?.kind, "delegate");
  const id = grant.result.decision?.id;
  assert.ok(id);
  const direct = await persistDecisionAnswer({ pr: 7, store, current, event: event("14", "Alice",
    "/tenet approve @eval", "2026-12-24T10:01:42Z"), delegation: context });
  assert.equal(direct.result.decision?.["x-delegation"], undefined);
  const health = await persistDecisionAnswer({ pr: 7, store, current, event: event("12", "Alice",
    "/tenet delegate accept-health-regression bob 2026-12-24T12:00:00Z pr-7", "2026-12-24T10:01:45Z"), delegation: context });
  assert.ok(health.result.decision?.id);
  const globals = await store.readDelegations();
  const waiver = { kind: "waive", name: "accept-health-regression", target: "lint", actor: "bob",
    subject: { kind: "change", digest: revision }, proof: { strength: "forge-verified", via: "reply", policy_revision: revision },
    scope: { area: "src", indicator: "lint" }, expiry: "2026-12-24T12:00:00Z",
    "x-delegation": health.result.decision?.id, "x-delegation-authorship": true };
  const observation = "observations/pr-7/" + "f".repeat(64) + ".json";
  const healthFiles = { ...globals.files, [observation]: JSON.stringify({ kind: "decision-observation", data: {
    repository: repo, pr: 7, decision: waiver, observation: { forge_actor: "Bob", created_at: "2026-12-24T10:01:46Z" },
  } }) };
  assert.equal(recordedHealthDecisions(healthFiles, repo, 7, {
    policyRevision: revision, policyDigest: revision, owners: policy.owners, author: "author", committers: ["other"], bots: [],
  })[0]?.account, "Alice");
  const wrongRevoke = await persistDecisionAnswer({ pr: 7, store, current, event: event("8", "Bob",
    "/tenet revoke " + id, "2026-12-24T10:01:50Z"), delegation: context });
  assert.equal(wrongRevoke.kept, false);
  assert.equal(wrongRevoke.result.decision, null);
  assert.ok(wrongRevoke.result.findings.some(({ code }) => code === "TN-DEC-ACTOR"));
  const answer = await persistDecisionAnswer({ pr: 7, store, current, event: event("2", "Bob",
    "/tenet approve @eval", "2026-12-24T10:02:00Z"), delegation: context });
  assert.equal(answer.result.decision?.actor, "alice");
  const stored = await store.readDecisions(7);
  assert.equal(JSON.parse(stored.files[answer.filename] ?? "{}").data?.candidate?.actor, "bob");
  const revoke = await persistDecisionAnswer({ pr: 7, store, current, event: event("3", "Alice",
    "/tenet revoke " + id, "2026-12-24T10:03:00Z"), delegation: context });
  assert.equal(revoke.kept, true);
  const after = await persistDecisionAnswer({ pr: 7, store, current, event: event("4", "Bob",
    "/tenet approve @eval", "2026-12-24T10:04:00Z"), delegation: context });
  assert.equal(after.result.decision, null);
  assert.ok(after.result.findings.some(({ code }) => code === "TN-DEC-ACTOR"));

  const authored = await persistDecisionAnswer({ pr: 7, store, current, event: event("5", "Alice",
    "/tenet delegate approve-definition bob 2026-12-24T12:00:00Z pr-7", "2026-12-24T10:05:00Z"), delegation: context });
  assert.equal(authored.result.decision?.kind, "delegate");
  const own = await persistDecisionAnswer({ pr: 7, store, current, event: event("6", "Bob",
    "/tenet approve @eval", "2026-12-24T10:06:00Z"), delegation: { ...context, committers: ["Bob"] } });
  assert.equal(own.result.decision, null);
  assert.ok(own.result.findings.some(({ code }) => code === "TN-DEC-ACTOR"));
});

test("[AB-4] campaign approval is never delegated, including old stored grants", () => {
  assert.equal(canDelegate("campaign-approval"), false);
  const revision = "sha1:" + "b".repeat(40);
  const old = { id: "old-campaign", kind: "delegate" as const, target: "campaign-approval", actor: "alice",
    subject: { kind: "commit" as const, digest: "sha1:" + "a".repeat(40) }, scope: { to: "bob", work: "*" },
    expiry: "2026-12-24T12:00:00Z", proof: { strength: "forge-verified", via: "reply", policy_revision: revision } };
  const result = delegatedActors({ records: [{ decision: old, issued_at: "2026-12-24T10:00:00Z" }],
    owners: policy.owners, holders: ["alice"], name: "campaign-approval", work: "pr-7", at: "2026-12-24T10:01:00Z",
    change_author: "author", committers: ["other"], bots: [], policy_revision: revision, required_strength: "forge-verified" });
  assert.deepEqual(result.actors, []);
  assert.equal(result.ignored[0]?.reason, "not-delegable");
});

const revision = "sha1:" + "b".repeat(40);
const grant = (change: Record<string, unknown> = {}) => ({
  schema_version: 1, kind: "delegation-grant", repository: repo, pr: 7, source_id: "1",
  content_digest: "sha256:" + "a".repeat(64), id: "sha256:" + "1".repeat(64), issued_at: "2026-12-24T10:00:00Z",
  giver_accounts: ["Alice", "Alice-alt"], decision: { id: "sha256:" + "1".repeat(64), kind: "delegate", name: "delegate",
    target: "approve-definition", actor: "alice", subject: { kind: "change", digest: revision },
    scope: { to: "bob", work: ["pr-7"] }, expiry: "2026-12-24T12:00:00Z",
    proof: { strength: "forge-verified", via: "reply", policy_revision: revision } }, policy_digest: revision, ...change,
});
const storedDecision = (strength = "forge-verified") => ({
  actor: "bob", name: "approve-definition", proof: { strength, policy_revision: revision },
  "x-delegation": "sha256:" + "1".repeat(64), "x-delegation-authorship": true,
});
const validPath = "decisions/delegations/" + "a".repeat(64) + ".json";

test("[AB-5] stored grants require valid paths, kinds, strength and nonconflicting copies", () => {
  const allows = (files: Record<string, unknown>, strength = "forge-verified") =>
    storedDelegationAllows(Object.entries(files), repo, "approve-definition", "pr-7", revision, ["alice"],
      storedDecision(strength), Date.parse("2026-12-24T10:01:00Z"));
  assert.equal(allows({ [validPath]: JSON.stringify(grant()) }, "person-present"), false);
  assert.equal(allows({ "decisions/delegations/not-a-hash.txt": JSON.stringify(grant()) }), false);
  assert.equal(allows({ [validPath]: JSON.stringify(grant({ schema_version: 99 })) }), false);
  assert.equal(allows({ [validPath]: JSON.stringify(grant({ decision: { ...grant().decision, kind: "approve" } })) }), false);
  const second = "decisions/delegations/" + "b".repeat(64) + ".json";
  assert.equal(allows({ [validPath]: JSON.stringify(grant()), [second]: JSON.stringify(grant({ decision: {
    ...grant().decision, expiry: "2026-12-24T13:00:00Z",
  } })) }), false);
});

test("[AB-6] the earliest revocation wins by instant, not by ISO string sort", () => {
  const revoke = (id: string, at: string) => ({ schema_version: 1, kind: "delegation-revoke", repository: repo, pr: 7,
    source_id: id, content_digest: "sha256:" + id.repeat(64), id: "sha256:" + "1".repeat(64), at, actor: "alice",
    decision: { ...grant().decision, kind: "resolve", name: "revoke-delegation" } });
  const files = { [validPath]: JSON.stringify(grant()),
    ["decisions/delegations/" + "b".repeat(64) + ".json"]: JSON.stringify(revoke("2", "2026-12-24T11:00:00Z")),
    ["decisions/delegations/" + "c".repeat(64) + ".json"]: JSON.stringify(revoke("3", "2026-12-24T11:00:00.500Z")) };
  const request = { repository: repo, work: "pr-7", decision_name: "approve-definition", decision_kind: "approve",
    allowed_actors: ["alice"], policy_revision: revision };
  const result = delegationActors({ tip: null, files }, { policy, pr: { number: 7, head: "a".repeat(40), base: "b".repeat(40), author: "author" },
    committers: ["other"], policyDigest: revision }, request as never, "2026-12-24T11:00:00.200Z");
  assert.deepEqual(result.actors, []);
});

test("[AB-7] health delegation checks active revision and every giver and receiver account", () => {
  const decision = { ...storedDecision(), kind: "waive", name: "accept-health-regression",
    subject: { kind: "change", digest: revision }, target: "lint" };
  const files = [[validPath, JSON.stringify(grant({ decision: { ...grant().decision, target: "accept-health-regression" } }))]] as const;
  const context = { policyRevision: revision, policyDigest: revision, owners: [{ id: "alice", forge_accounts: ["Alice", "Alice-alt"] },
    { id: "bob", forge_accounts: ["Bob", "Bob-alt"] }], author: "author", committers: ["other"], bots: [] };
  assert.equal(delegationGiverAccount(files, repo, 7, decision as never, "2026-12-24T10:01:00Z", context), "Alice");
  assert.equal(delegationGiverAccount(files, repo, 7, decision as never, "2026-12-24T10:01:00Z",
    { ...context, policyRevision: "sha1:" + "c".repeat(40) }), undefined);
  assert.equal(delegationGiverAccount(files, repo, 7, decision as never, "2026-12-24T10:01:00Z",
    { ...context, committers: ["Alice-alt"] }), undefined);
  assert.equal(delegationGiverAccount(files, repo, 7, decision as never, "2026-12-24T10:01:00Z",
    { ...context, author: "Bob-alt" }), undefined);
});
