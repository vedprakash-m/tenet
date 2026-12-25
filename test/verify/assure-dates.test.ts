// `assure`: when the two vision approvals count. Split from assure-activation.test.ts for time only.
import assert from "node:assert/strict";
import test from "node:test";
import { day, ratification, world } from "./assure-world.ts";

test("approval dates are the forge's creation times, whenever and however often an answer is delivered", async (t) => {
  const w = await world(t, "assure");
  const head = await w.commit();
  const other = await w.commit();
  // Two candidates, so two requests are outstanding before either is answered.
  await w.run(head, day(1));
  await w.run(other, day(1, 11), "agent-bot", 2);
  const answers = await w.answers("amend-vision");
  assert.equal(answers.length, 2);
  const missing = async (candidate: string) => {
    await w.observe(candidate);
    return (await w.run(candidate, day(9))).reason;
  };
  // Signed on one date; the second reaches the recorder days later.
  await answers[0]!.deliver(day(1, 12));
  await answers[1]!.deliver(day(1, 13));
  assert.match(await missing(head), /two signed amend-vision approvals/u, "a late delivery adds no date");
});

test("an out-of-order or repeated delivery counts each approval's own date once", async (t) => {
  const w = await world(t, "assure");
  const head = await w.commit();
  const other = await w.commit();
  await w.run(head, day(1));
  await w.run(other, day(1, 11), "agent-bot", 2);
  const [first, second] = await w.answers("amend-vision");
  await second!.deliver(day(2, 9));
  await second!.deliver(day(2, 9));
  await w.observe(head);
  assert.match((await w.run(head, day(3))).reason, /two signed amend-vision approvals/u, "one approval, delivered twice");
  await first!.deliver(day(1, 12));
  assert.equal((await w.run(head, day(3, 11))).reason, "", "the earlier approval arrives last");
});

test("dual-utc-ratification: a changed vision starts again", async (t) => {
  const w = await world(t, "assure");
  await w.ratify();
  const head = await w.commit();
  await w.observe(head);
  const ready = await w.run(head, day(3));
  assert.equal(ready.reason, "");
  assert.equal(ready.conclusion, "success", JSON.stringify(ready.card));
  const changed = await w.commit({ "tenet/vision.md": "# Vision\nOther words.\n" });
  await w.observe(changed);
  assert.match((await w.run(changed, day(3, 11))).reason, /two signed amend-vision approvals/u);
});
