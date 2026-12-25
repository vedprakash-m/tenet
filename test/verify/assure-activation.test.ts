// Turning on `level: assure`, through the real recorder, real Git records and real signed evidence (CP-0047).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { securityKey } from "./assure/sshsig.ts";
import {
  GitRecords,
  day,
  loadPolicy,
  ratification,
  record,
  repository,
  sha256,
  tenetYaml,
  world,
} from "./assure-world.ts";

test("assure-is-not-observe: a complete request selects assure; an incomplete one is refused by name", async (t) => {
  const repo = await tmpRepo("assure-level");
  t.after(repo.cleanup);
  const key = securityKey();
  const load = async (text: string) => { await repo.write("tenet.yaml", text); return loadPolicy({ cwd: repo.path }); };
  const policy = await load(tenetYaml("assure", key));
  assert.equal(policy.level, "assure");
  assert.equal(policy.findings.some((item) => item.code === "TN-POLICY-LEVEL-UNAVAILABLE"), false);
  await assert.rejects(load(tenetYaml("assure", key, { check: false })), /holdout\.check/u);
  await assert.rejects(load(tenetYaml("assure", key, { holdout: "in-repo" })), /holdout\.mode external/u);
  const alpha = await load(tenetYaml("assure", key).replace("~0.1", "0.1.0-alpha.0"));
  assert.equal(alpha.level, "observe", "an alpha standard keeps its behaviour");
});

test("signed-activation-from-verify: one unchanged candidate, two dates, then the holdout, then the decision", async (t) => {
  const w = await world(t, "verify");
  const head = await w.commit({ "tenet.yaml": tenetYaml("assure", w.key) });
  const names = async () => (await w.requests()).map((item) => item.decision_name).sort();
  const before = await w.run(head, day(1));
  assert.equal(before.conclusion, "failure");
  assert.match(before.reason, /two signed amend-vision approvals.*activation.*holdout check/u);
  assert.deepEqual(await names(), ["amend-vision"]);
  await w.run(head, day(1, 11));
  assert.equal((await w.requests()).length, 1, "one outstanding request is not asked twice");
  assert.equal((await w.sign("amend-vision", day(1, 11))).decision?.proof.strength, "person-present");

  await w.run(head, day(1, 12));
  assert.equal((await w.requests()).length, 1, "one approval for each UTC date");
  await w.run(head, day(2));
  assert.deepEqual(await names(), ["amend-vision", "amend-vision"]);
  assert.equal((await w.sign("amend-vision", day(2, 11))).decision?.kind, "approve");

  // The activation is not asked for while another prerequisite is missing.
  const unproved = await w.run(head, day(2, 12));
  assert.doesNotMatch(unproved.reason, /amend-vision/u);
  assert.match(unproved.reason, /activation.*holdout check/u);
  assert.equal((await w.requests()).length, 2);

  await w.observe(head);
  await w.run(head, day(2, 13));
  assert.deepEqual(await names(), ["amend-vision", "amend-vision", "change-policy"]);
  assert.equal((await w.sign("change-policy", day(2, 14))).decision?.kind, "approve");
  const ready = await w.run(head, day(2, 15));
  assert.equal(ready.reason, "", JSON.stringify(ready.card.why));
  assert.equal(ready.wrote, true, "a redelivery with a new outcome is kept beside the first record");
  assert.deepEqual(ready.card.rules, [], "nothing else holds the change that turns assure on");
  assert.equal(ready.conclusion, "success");

  // The approval was for that target revision: on a moved base it is asked again, and the card says why.
  const moved = w.repo.git(["commit-tree", `${w.base}^{tree}`, "-p", w.base, "-m", "moved"]).trim();
  const stale = await w.run(head, day(2, 16), "agent-bot", 1, moved);
  assert.match(stale.reason, /earlier target revision/u);
  assert.equal(stale.conclusion, "failure");
  assert.equal((await names()).filter((name) => name === "change-policy").length, 2);

  // The approval clears the level change in tenet.yaml and nothing beside it.
  let hour = 3;
  for (const [what, files] of [
    ["another key of tenet.yaml", { "tenet.yaml": tenetYaml("assure", w.key).replace("run: tests", "run: tests --all") }],
    ["another protected file", { "tenet.yaml": tenetYaml("assure", w.key), CODEOWNERS: "* @owner-login\n" }],
  ] as const) {
    const wider = await w.commit(files);
    await w.observe(wider);
    await w.run(wider, day(hour, 1));
    assert.equal((await w.sign("change-policy", day(hour, 2))).decision?.kind, "approve", what);
    const held = await w.run(wider, day(hour, 3));
    assert.equal(held.reason, "", what);
    assert.equal(held.conclusion, "failure", what);
    assert.ok(held.card.rules.some((item) => item.rule === "protected-surfaces"), what);
    hour += 1;
  }
});

test("activation needs a protected verify base", async (t) => {
  const w = await world(t, "protect");
  const head = await w.commit({ "tenet.yaml": tenetYaml("assure", w.key) });
  await w.observe(head);
  const result = await w.run(head, day(1));
  assert.match(result.reason, /a protected target at level verify/u);
  assert.deepEqual(await w.requests(), []);
});

test("no-opt-in-identical: a project at verify gets no assure rule, request or note", async (t) => {
  const w = await world(t, "verify");
  const result = await w.run(await w.commit(), day(1));
  assert.equal(result.reason, "");
  assert.equal(result.conclusion, "success", JSON.stringify(result.card));
  assert.deepEqual(await w.requests(), []);
  assert.doesNotMatch(JSON.stringify(result.card), /assure/u);
});

test("tenet level assure names the missing prerequisite and writes nothing", async (t) => {
  const { level } = await import("../../dist/commands/level.js");
  const repo = await tmpRepo("assure-command");
  t.after(repo.cleanup);
  const text = tenetYaml("verify", securityKey(), { check: false });
  await repo.write("tenet.yaml", text);
  await assert.rejects(level("assure", { cwd: repo.path }), /holdout\.check/u);
  assert.equal(await readFile(path.join(repo.path, "tenet.yaml"), "utf8"), text);
});

test("a key revoked later keeps its earlier approvals; a proposed policy that cannot load is refused by name", async (t) => {
  const w = await world(t, "verify");
  const head = await w.commit({ "tenet.yaml": tenetYaml("assure", w.key, { check: false }) });
  const refused = await w.run(head, day(1));
  assert.match(refused.reason, /holdout\.check/u);
  assert.equal(refused.conclusion, "failure");
  assert.deepEqual(await w.requests(), [], "nothing is asked for a policy that cannot load");

  const active = await world(t, "assure");
  await active.ratify();
  const records = new GitRecords(active.repo.path);
  const files = Object.assign({}, ...(await Promise.all(
    [records.readDecisions(1), records.readFiledDecisions(), records.readObservations()])).map((item) => item.files));
  const dates = (revoked?: string) => ratification({
    policy: {}, bots: [], repository, tested_commit: active.base, policy_digest: "", files,
    vision_digest: `sha256:${sha256("# Vision\nFirst words.\n")}`,
    owners: [{ id: "owner", forge_accounts: ["owner-login"],
      keys: [{ public_key: active.key.line, added: "2028-01-01", ...(revoked ? { revoked } : {}) }] }],
  }).dates.length;
  assert.equal(dates(), 2);
  assert.equal(dates("2029-02-01"), 2, "revoked after the approvals");
  assert.equal(dates("2029-01-02"), 1, "revoked before the second approval");
});
