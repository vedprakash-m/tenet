// Approvals by risk: what a later answer, push or run changes. Split from approvals-by-risk.test.ts for time only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { sha256 } from "../../dist/core/hash.js";
import { record } from "../../dist/verify/record.js";
import { reconstructWork } from "../../dist/views/reconstruction.js";
import { approval, repository, world } from "./approvals-world.ts";

// What the recorder runs after a review is captured, with no new test run.
test("[CP-0032] a re-check follows approval and dismissal and keeps every earlier proof", async (t) => {
  const { result, recheck, reviews, records, head, repo } = await world(t, { definedBy: "ann" });
  assert.equal(result.conclusion, "failure");
  const review = { id: "200", state: "APPROVED", commit: head, submittedAt: "2026-12-24T11:00:00Z", actor: "Bob",
    contentDigest: "sha256:" + "2".repeat(64) };
  const proofs = async () => repo.git(["ls-tree", "-r", "--name-only", (await records.read(["proof/pr-8/latest"])).tip!, "proof/"])
    .split("\n").filter((name) => /77-1[^/]*[.]json$/.test(name));
  // What `tenet inspect pr-8` reads is the record added last.
  const inspected = async () => {
    repo.git(["fetch", "-q", "origin", "+refs/tenet/records:refs/tenet/records"]);
    return (await reconstructWork(repo.path, "pr-8")).checks.state;
  };
  const check = async (delivery: string, conclusion: string, kept: number) => {
    const again = await recheck(delivery);
    assert.equal(again.conclusion, conclusion, JSON.stringify(again.card.why));
    assert.equal(again.wrote, true);
    assert.equal((await proofs()).length, kept);
    assert.equal(await inspected(), conclusion === "success" ? "passed" : "failed");
  };
  const first = await proofs();
  reviews.push(review);
  await check("1", "success", 2);
  // The same delivery again writes the same bytes.
  await check("1", "success", 2);
  reviews[0]!.state = "DISMISSED";
  await check("2", "failure", 3);
  reviews[0]!.state = "APPROVED";
  await check("3", "success", 4);
  for (const name of first) assert.ok((await proofs()).includes(name), name);
});

test("[CP-0032] a result whose answers changed while it was made is not published as passing", async (t) => {
  const { recheck, reviews, records, head, repo, conclusions, during, reads } = await world(t, { definedBy: "ann" });
  const tip = async () => (await records.read(["proof/pr-8/latest"])).tip!;
  const inspected = async () => {
    repo.git(["fetch", "-q", "origin", "+refs/tenet/records:refs/tenet/records"]);
    return (await reconstructWork(repo.path, "pr-8")).checks.state;
  };
  // The older, passing evaluation read the approval; it is dismissed before the result is written.
  reviews.push(approval(head));
  reads();
  during.reviews = (read) => { if (read === 2) reviews[0]!.state = "DISMISSED"; };
  assert.equal((await recheck("older")).conclusion, "failure");
  assert.equal(conclusions.at(-1), "failure");
  assert.equal(await inspected(), "failed");
  // The same delivery again signs and keeps nothing new.
  during.reviews = undefined as never;
  reviews[0]!.state = "APPROVED";
  assert.equal((await recheck("again")).conclusion, "success");
  const kept = await tip();
  assert.equal((await recheck("again")).conclusion, "success");
  assert.equal(await tip(), kept);
  // Answers that keep changing are reported, never passed.
  reads();
  during.reviews = () => { reviews[0]!.contentDigest = `sha256:${reviews[0]!.contentDigest.slice(8)}f`; };
  const unsettled = await recheck("moving");
  assert.equal(unsettled.conclusion, "failure");
  assert.match(unsettled.card.why.map(({ text }) => text).join("\n"), /not settled, run the check again/u);
  assert.equal(conclusions.at(-1), "failure");
  assert.equal(await inspected(), "failed");
});

test("[CP-0032] a push or a newer test run during an evaluation is not passed over", async (t) => {
  const { recheck, reviews, records, head, repo, pull, run, conclusions, during, reads, deliver } =
    await world(t, { definedBy: "ann" });
  reviews.push(approval(head));
  reads();
  const pushed = repo.git(["commit-tree", `${head}^{tree}`, "-p", head, "-m", "pushed"]).trim();
  during.reviews = (read) => { if (read === 2) pull.head = pushed; };
  // The new head has no test run of its own yet, so nothing passes.
  assert.equal((await recheck("push")).conclusion, "failure");
  assert.ok(!conclusions.includes("success"), conclusions.join());
  pull.head = head;
  during.reviews = undefined as never;
  // A delivery for a run that is no longer the newest is judged again from the newest one.
  const older = { ...run };
  Object.assign(run, { id: "78", startedAt: "2026-12-26T12:00:00Z" });
  await deliver({ kind: "workflow_run", repository: older.repository, run: older, base: pull.base, pulls: [8] });
  const tip = (await records.read(["proof/pr-8/latest"])).tip!;
  assert.match(repo.git(["ls-tree", "-r", "--name-only", tip, "proof/"]), /\/78-1-decision-/u);
});

test("[CP-0032] two answers in either order, and one a replaced job lost, are read at the next event", async (t) => {
  const { recheck, reviews, head } = await world(t, { definedBy: "ann", raised: 2 });
  const bob = approval(head);
  const ann = { ...approval(head, "ann-alt", "201"), state: "CHANGES_REQUESTED" };
  reviews.push(bob);
  assert.equal((await recheck("bob")).conclusion, "success");
  // No event arrives for this review: the next one reads it from the forge.
  reviews.push({ ...bob, id: "202", state: "DISMISSED" });
  assert.equal((await recheck("next")).conclusion, "failure");
  reviews.splice(0, reviews.length, ann, bob);
  const one = (await recheck("ann")).conclusion;
  reviews.splice(0, reviews.length, bob, ann);
  assert.equal((await recheck("bob")).conclusion, one);
  assert.equal((await recheck("ann")).conclusion, one);
});
