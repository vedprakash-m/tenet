// CP-0029, R-108 and R-203: a delegated decision right counts only while every condition holds.
import assert from "node:assert/strict";
import test from "node:test";
import { delegatedActors, type DelegationInput, type DelegationRecord } from "../../dist/verify/delegation.js";
import type { Decision } from "../../src/types/generated.js";

const owners = [
  { id: "ana", forge_accounts: ["ana-gh"] },
  { id: "bo", forge_accounts: ["bo-gh"] },
  { id: "cy", forge_accounts: ["cy-gh"] },
];

function decision(change: Record<string, unknown> = {}): Decision {
  return {
    id: "d1", kind: "delegate", target: "accept-risk", actor: "ana",
    subject: { kind: "commit", digest: "sha1:" + "a".repeat(40) },
    scope: { to: "bo", work: ["CP-0001"] },
    expiry: "2026-02-01T00:00:00Z",
    proof: { strength: "forge-verified", via: "reply", policy_revision: "sha1:" + "b".repeat(40) },
    ...change,
  } as unknown as Decision;
}

function record(change: Record<string, unknown> = {}, extra: Partial<DelegationRecord> = {}): DelegationRecord {
  return { decision: decision(change), issued_at: "2026-01-01T00:00:00Z", ...extra };
}

function ask(records: readonly DelegationRecord[], change: Partial<DelegationInput> = {}) {
  return delegatedActors({
    records, owners, holders: ["ana"], name: "accept-risk", work: "CP-0001",
    at: "2026-01-15T00:00:00Z", change_author: "cy-gh", required_strength: "forge-verified",
    committers: ["cy-gh"], bots: [], policy_revision: "sha1:" + "b".repeat(40), ...change,
  });
}

const actors = (records: readonly DelegationRecord[], change: Partial<DelegationInput> = {}) =>
  ask(records, change).actors;

test("a live delegation from a holder adds the delegate", () => {
  const result = ask([record()]);
  assert.deepEqual(result.actors, ["bo"]);
  assert.deepEqual(result.via, { bo: "d1" });
  assert.deepEqual(result.ignored, []);
  assert.deepEqual(actors([record({ scope: { to: "bo", work: "*" } })]), ["bo"]);
});

test("without delegations nothing changes", () => {
  assert.deepEqual(ask([]), { actors: [], via: {}, ignored: [] });
});

test("an expired delegation no longer counts", () => {
  assert.deepEqual(actors([record()], { at: "2026-01-31T23:59:59Z" }), ["bo"]);
  assert.deepEqual(actors([record()], { at: "2026-02-01T00:00:00Z" }), []);
  assert.deepEqual(actors([record()], { at: "2026-03-01T00:00:00Z" }), []);
  assert.equal(ask([record()], { at: "2026-02-01T00:00:00Z" }).ignored[0]?.reason, "expired");
});

test("a delegation does not count before it was given", () => {
  assert.deepEqual(actors([record()], { at: "2025-12-31T23:59:59Z" }), []);
});

test("a withdrawn delegation counts as absent from the withdrawal on, in every copy", () => {
  const withdrawn = record({}, { withdrawn_at: "2026-01-10T00:00:00Z" });
  assert.deepEqual(actors([withdrawn]), []);
  assert.deepEqual(actors([record(), withdrawn]), []);
  assert.deepEqual(actors([withdrawn], { at: "2026-01-09T00:00:00Z" }), ["bo"]);
  assert.deepEqual(actors([record({}, { withdrawn_at: "soon" })]), []);
});

test("a malformed delegation counts as absent", () => {
  const bad: Record<string, unknown>[] = [
    { id: undefined }, { expiry: undefined }, { expiry: "2026-02-30T00:00:00Z" }, { expiry: "later" },
    { scope: undefined }, { scope: "bo" }, { scope: { to: "bo" } }, { scope: { to: "bo", work: [] } },
    { scope: { to: "bo", work: ["CP-0001", 2] } }, { scope: { to: "bo", work: "all" } },
    { scope: { to: "bo", work: "*", onward: true } }, { scope: { work: "*" } },
    { kind: "approve" }, { name: "accept-risk" }, { proof: undefined },
  ];
  for (const change of bad) assert.deepEqual(actors([record(change)]), [], JSON.stringify(change));
  assert.deepEqual(actors([record({}, { issued_at: "yesterday" })]), []);
  assert.deepEqual(actors([null as unknown as DelegationRecord]), []);
  assert.deepEqual(actors([record()], { at: "now" }), []);
});

test("two different records under one id both count as absent", () => {
  assert.deepEqual(actors([record(), record({ scope: { to: "cy", work: "*" } })], { change_author: "dee" }), []);
  assert.deepEqual(actors([record(), record()]), ["bo"]);
});

test("only the exact decision name and the listed work are delegated", () => {
  assert.deepEqual(actors([record()], { name: "accept-findings" }), []);
  assert.deepEqual(actors([record({ target: "accept-*" })]), []);
  assert.deepEqual(actors([record()], { work: "CP-0002" }), []);
});

test("nobody gives more than they hold, and nothing is passed onward", () => {
  assert.deepEqual(actors([record({ actor: "cy" })]), []);
  assert.deepEqual(actors([record({ actor: "mallory" })], { holders: ["mallory"] }), []);
  const onward = record({ id: "d2", actor: "bo", scope: { to: "cy", work: "*" } });
  assert.deepEqual(actors([record(), onward], { change_author: "dee" }), ["bo"]);
});

test("the delegate is another listed owner", () => {
  assert.deepEqual(actors([record({ scope: { to: "ana", work: "*" } })]), []);
  assert.deepEqual(actors([record({ scope: { to: "mallory", work: "*" } })]), []);
  assert.deepEqual(actors([record()], { owners: [...owners, { id: "bo", forge_accounts: ["x"] }] }), []);
  assert.deepEqual(actors([record()], { owners: [owners[0]!, { id: "bo", forge_accounts: [] }] }), []);
  assert.deepEqual(actors([record()], { owners: [owners[0]!, { id: "bo", forge_accounts: ["ANA-GH"] }] }), []);
});

test("a delegation never lets the author approve their own change", () => {
  assert.deepEqual(actors([record()], { change_author: "BO-gh" }), []);
  assert.deepEqual(actors([record()], { change_author: "" }), []);
});

test("a delegation does not raise proof strength", () => {
  const weak = { proof: { strength: "local", via: "cli", policy_revision: "sha1:" + "b".repeat(40) } };
  assert.deepEqual(actors([record(weak)]), []);
  assert.deepEqual(actors([record()], { required_strength: "person-present" }), []);
  const strong = { proof: { strength: "person-present", via: "key", policy_revision: "sha1:" + "b".repeat(40) } };
  assert.deepEqual(actors([record(strong)], { required_strength: "person-present" }), ["bo"]);
});

test("the right to delegate and changes to trust controls are never delegated", () => {
  for (const name of ["delegate", "change-policy", "widen-permission", "amend-vision"]) {
    assert.deepEqual(actors([record({ target: name })], { name }), [], name);
  }
});

test("neither the giver nor the delegate may have written the change", () => {
  for (const login of ["ana-gh", "ANA-GH", "bo-gh", "Bo-GH"]) {
    assert.deepEqual(actors([record()], { change_author: login }), [], login);
    assert.deepEqual(actors([record()], { committers: ["cy-gh", login] }), [], login);
  }
  assert.equal(ask([record()], { committers: ["ana-gh"] }).ignored[0]?.reason, "own-change");
});

test("unknown authorship means the delegation does not count", () => {
  for (const change of [{ change_author: "" }, { committers: undefined }, { committers: [] }, { committers: ["cy-gh", ""] }]) {
    assert.deepEqual(actors([record()], change), [], JSON.stringify(change));
  }
});

test("the giver has a forge account and is not a bot, and no bot receives", () => {
  const rest = owners.slice(1);
  assert.deepEqual(actors([record()], { owners: [{ id: "ana" }, ...rest] }), []);
  assert.deepEqual(actors([record()], { owners: [{ id: "ana", forge_accounts: [] }, ...rest] }), []);
  assert.deepEqual(actors([record()], { bots: [{ forge_accounts: ["ANA-gh"] }] }), []);
  assert.deepEqual(actors([record()], { bots: [{ forge_accounts: ["bo-gh"] }] }), []);
  assert.deepEqual(actors([record()], { bots: [{ forge_accounts: ["other-bot"] }, {}] }), ["bo"]);
});

test("a delegation given under another policy revision does not count", () => {
  assert.equal(ask([record()], { policy_revision: "sha1:" + "c".repeat(40) }).ignored[0]?.reason, "policy-changed");
  assert.deepEqual(actors([record()], { policy_revision: "" }), []);
});
