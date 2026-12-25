// Approvals by risk: who is still needed for each lane.
import assert from "node:assert/strict";
import { test } from "node:test";
import { sha256 } from "../../dist/core/hash.js";
import { type Review, type Setup, approval, definition, owed, world } from "./approvals-world.ts";

test("[CP-0034] a deep change with only its definition approval is held, and the card says who is still needed", async (t) => {
  const { result, why, published } = await world(t, { definedBy: "ann" });
  assert.equal(result.conclusion, "failure");
  assert.match(why, /deep lane, which needs 2 human decisions\. It has 1 \(ann\)/);
  assert.match(why, /Still needed: 1 approval of the latest commit from: bob\./);
  assert.match(published, owed);
});

test("[CP-0034] a second person's approval of the latest commit is enough", async (t) => {
  const { result, why, stored } = await world(t, { definedBy: "ann", reviews: [{ actor: "Bob" }] });
  assert.equal(result.conclusion, "success", why);
  assert.doesNotMatch(why, owed);
  assert.doesNotMatch(stored, owed);
});

test("[CP-0034] Bob's latest-commit review alone satisfies a careful change", async (t) => {
  const { result, why } = await world(t, { lane: "careful", reviews: [{ actor: "Bob" }] });
  assert.equal(result.conclusion, "success", why);
  assert.doesNotMatch(why, owed);
});

test("[CP-0034] one person, the author, a bot, a stranger, a stale or a withdrawn approval add nothing", async (t) => {
  const cases: Array<[string, Setup]> = [
    ["the same person's other account", { reviews: [{ actor: "ann-alt" }] }],
    ["the author", { author: "bob", reviews: [{ actor: "bob" }] }],
    ["a bot", { reviews: [{ actor: "robot" }] }],
    ["an account no owner lists", { reviews: [{ actor: "carol" }] }],
    ["an older commit", { reviews: [{ actor: "bob", old: true }] }],
    ["a dismissed review", { reviews: [{ actor: "bob", state: "DISMISSED" }] }],
    ["changes asked for afterwards", { reviews: [{ actor: "bob" }, { actor: "bob", state: "CHANGES_REQUESTED" }] }],
    ["a dismissal the records hold", { reviews: [{ actor: "bob" }], storedDismissal: "100" }],
  ];
  for (const [name, setup] of cases) {
    const { result, why } = await world(t, { definedBy: "ann", ...setup });
    assert.equal(result.conclusion, "failure", name);
    assert.match(why, /It has 1 \(ann\)/, name);
  }
});

test("[CP-0034] the author's own definition approval does not count, and unreadable reviews count as none", async (t) => {
  const own = await world(t, { lane: "careful", definedBy: "ann", author: "ann-alt" });
  assert.equal(own.result.conclusion, "failure");
  assert.match(own.why, /careful lane, which needs 1 human decision\. It has 0/);
  const blind = await world(t, { definedBy: "ann", noReviews: true });
  assert.equal(blind.result.conclusion, "failure");
  assert.match(blind.why, /could not be read/);
});

test("[CP-0034] careful passes on its definition approval; quick needs none; a project may ask more", async (t) => {
  const careful = await world(t, { lane: "careful", definedBy: "ann" });
  assert.equal(careful.result.conclusion, "success", careful.why);
  const quick = await world(t, { lane: null });
  assert.equal(quick.result.conclusion, "success", quick.why);
  const raised = await world(t, { lane: null, raised: 1 });
  assert.equal(raised.result.conclusion, "failure");
  assert.match(raised.why, /quick lane, which needs 1 human decision\. It has 0/);
});

test("[CP-0034] the change cannot lower its own lane", async (t) => {
  const { result, why } = await world(t, { baseLane: "deep", lane: "quick" });
  assert.equal(result.conclusion, "failure");
  assert.match(why, /deep lane, which needs 2/);
});

test("[CP-0034] a verify project without `approvals` keeps the 0.4.5 card and conclusion", async (t) => {
  for (const lane of ["deep", "careful"]) {
    const { result, stored, published, asked } = await world(t, { unlisted: true, lane });
    assert.equal(result.conclusion, "success", lane);
    assert.equal(asked(), 0, lane);
    assert.deepEqual(result.card.rules, [], lane);
    assert.deepEqual(result.card.why, [{ text: "tests written in this change require reviewer judgment", class: "judge" }], lane);
    for (const text of [stored, published]) assert.doesNotMatch(text, /approvals[:-]/, lane);
  }
});

test("[CP-0034] below verify nothing changes", async (t) => {
  for (const level of ["observe", "protect"] as const) {
    const { result, why, stored, published, asked } = await world(t, { level, definedBy: "ann", raised: 3 });
    assert.equal(asked(), 0, level);
    assert.notEqual(result.conclusion, "failure", level);
    for (const text of [why, stored, published, JSON.stringify(result.card.rules)]) assert.doesNotMatch(text, /approvals[:-]/, level);
  }
});

test("[CP-0034] an answer that was never asked for or filed does not count", async (t) => {
  const { result, why } = await world(t, { lane: "careful", forgedBy: "ann" });
  assert.equal(result.conclusion, "failure");
  assert.match(why, /careful lane, which needs 1 human decision\. It has 0/);
});

test("[CP-0034] each changed packet needs its own lane's number", async (t) => {
  const { result, why } = await world(t, { lane: "careful", secondPacket: "careful", definedBy: "ann" });
  assert.equal(result.conclusion, "failure");
  assert.match(why, /careful lane, which needs 1 human decision\. It has 0/);
  assert.match(why, /CP-0002/);
});

test("[CP-0034] at equal or unreadable times a non-approval wins", async (t) => {
  const at = "2026-12-24T10:00:00Z";
  const cases: Array<[string, Review[]]> = [
    ["the same second", [{ actor: "bob", state: "CHANGES_REQUESTED", at }, { actor: "bob", at }]],
    ["an unreadable objection", [{ actor: "bob", state: "CHANGES_REQUESTED", at: "unknown" }, { actor: "bob", at }]],
    ["an unreadable approval", [{ actor: "bob", at: "unknown" }]],
  ];
  for (const [name, reviews] of cases) {
    const { result, why } = await world(t, { definedBy: "ann", reviews });
    assert.equal(result.conclusion, "failure", name);
    assert.match(why, /It has 1 \(ann\)/, name);
  }
});

test("[CP-0034] a packet file that is not an object is an unknown lane, so deep", async (t) => {
  for (const packetText of ["- a list\n", "just words\n"]) {
    const { result, why } = await world(t, { packetText });
    assert.equal(result.conclusion, "failure", packetText);
    assert.match(why, /deep lane, which needs 2/, packetText);
  }
});

test("[CP-0034] the same run delivered again after an approval keeps both records", async (t) => {
  const { result, deliver, reviews, records, head, repo } = await world(t, { definedBy: "ann" });
  assert.equal(result.conclusion, "failure");
  reviews.push({ id: "200", state: "APPROVED", commit: head, submittedAt: "2026-12-24T11:00:00Z", actor: "Bob",
    contentDigest: "sha256:" + "2".repeat(64) });
  const again = await deliver();
  assert.equal(again.conclusion, "success", JSON.stringify(again.card.why));
  assert.equal(again.wrote, true);
  const tip = (await records.read(["proof/pr-8/latest"])).tip!;
  const proofs = repo.git(["ls-tree", "-r", "--name-only", tip, "proof/"]).split("\n")
    .filter((name) => /77-1[^/]*[.]json$/.test(name));
  assert.equal(proofs.length, 2, proofs.join(", "));
  // A third delivery changes nothing and is accepted.
  assert.equal((await deliver()).conclusion, "success");
});
