// `assure`: the hidden-test result. Split from assure-activation.test.ts for time only.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { day, world } from "./assure-world.ts";

test("external-holdout-required: missing, wrong-target, incomplete and forged observations all fail", async (t) => {
  const w = await world(t, "assure");
  await w.ratify();
  const other = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const cases: Array<[string, (head: string) => Promise<void>]> = [
    ["absent", async () => {}],
    ["another revision", (head) => w.observe(head, {}, { tested_commit: w.base })],
    ["isolation not declared", (head) => w.observe(head, { isolation: "proven" })],
    ["no check run", (head) => w.observe(head, { check_run_id: 0 })],
    ["no app", (head) => w.observe(head, { app_id: 0 })],
    ["failed", (head) => w.observe(head, { passed: false })],
    ["another key", (head) => w.observe(head, {}, {}, { algorithm: "ed25519", private_key: other })],
  ];
  for (const [name, arrange] of cases) {
    const head = await w.commit();
    await arrange(head);
    const result = await w.run(head, day(3));
    assert.match(result.reason, /external holdout check "hidden-cases"/u, name);
    assert.equal(result.conclusion, "failure", name);
  }
  const head = await w.commit();
  await w.observe(head);
  const complete = await w.run(head, day(3));
  assert.equal(complete.reason, "", "a complete observation is accepted");
  assert.deepEqual(complete.card.rules, [], "a normal change with assure on and everything satisfied");
  assert.equal(complete.conclusion, "success");
});
