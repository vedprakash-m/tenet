import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { GitRecords, keepRecord } from "../../dist/verify/records.js";
import { applyPromiseDecision, keepPromiseObservation, projectStoredPromise, promoteContinuingPromises } from "../../dist/verify/promise-records.js";
import { workClose, workDecide } from "../../dist/work/operations.js";
import { parseAcceptance } from "../../dist/reports/index.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const at = "2026-12-24T00:00:00Z";
const claim = { id: "keep-api", type: "preservation", selector: { paths: ["src/**"] }, lifetime: "continuing",
  owner: "Owner", "x-proving-cases": ["AB-1"] };
const declaration = { id: "01JDF000000000000000000001", prev: [], type: "claim.stated", work: "CP-1234",
  time: "2026-12-23T23:00:00Z", by: "Owner", data: { claim } };
const close = { id: "01JDF000000000000000000002", prev: [declaration.id], type: "work.closed", work: "CP-1234",
  time: at, by: "tenet-recorder", data: { endpoint: "checked" } };
const context = { repository: "fixture/checkout", policyRevision: "sha1:" + "a".repeat(40), filedBy: "Verifier" };

test("[B5] verified close promotes explicit continuing claims once and leaves legacy closes alone", async () => {
  const promises = promoteContinuingPromises([declaration], close, true);
  assert.equal(promises.length, 1);
  assert.equal(promises[0]?.claim_id, "keep-api");
  assert.equal(promises[0]?.promoted_at, at);
  assert.deepEqual(promises[0]?.proving_cases, ["AB-1"]);
  assert.deepEqual(promoteContinuingPromises([declaration], close, false), []);
  assert.deepEqual(promoteContinuingPromises([], close, true), []);
  assert.deepEqual(promoteContinuingPromises([declaration], { ...close, data: { endpoint: "implemented-unverified" } }, true), []);
});

test("[B5] real work close records promotion in the close event", async () => {
  const repo = await tmpRepo("b5-close");
  const origin = await tmpRepo("b5-close-origin");
  try {
    origin.git(["config", "receive.denyCurrentBranch", "ignore"]);
    repo.git(["remote", "add", "origin", origin.path]);
    await repo.write("tenet.yaml", "standard: 0.1.1\nlevel: observe\npaths: {records: tenet}\n");
    const folder = "tenet/packets/CP-1234-test";
    await repo.write(`${folder}/packet.yaml`, "id: CP-1234\ntitle: Test work\ntype: feature\nlane: quick\nstage: verify\nstatus: active\nhistory: []\n");
    await repo.write(`${folder}/events/${declaration.id}.json`, JSON.stringify(declaration));
    const gate = "01JDF000000000000000000003";
    const proof = `proof/pr-1/${"a".repeat(16)}/7-1.json`;
    await repo.write(`${folder}/events/${gate}.json`, JSON.stringify({ id: gate, prev: [declaration.id], type: "gate", work: "CP-1234",
      time: "2026-12-23T23:30:00Z", by: "tenet-recorder", data: { station: "verify", verdict: "advance", "x-recorder-proof": proof } }));
    repo.git(["add", "."]);
    repo.git(["commit", "-qm", "fixture"]);
    const expected = JSON.parse(await readFile("pkg/conformance/card/p01-clean-pass-success/expected.json", "utf8")).card;
    const card = { ...expected, evaluation_id: "a".repeat(16) };
    const store = new GitRecords(repo.path);
    assert.equal(await store.write({ tip: null, files: {} }, { [proof]: JSON.stringify(card) + "\n" }, "proof"), true);
    const tip = (await store.read([proof])).tip;
    assert.ok(tip);
    repo.git(["update-ref", "refs/tenet/records", tip!]);
    const closed = await workClose("CP-1234", {}, { cwd: repo.path, now: () => new Date(at), actor: "Owner" });
    assert.equal(closed.result.work?.endpoint, "checked");
    const names = await readdir(path.join(repo.path, folder, "events"));
    const event = JSON.parse(await readFile(path.join(repo.path, folder, "events", names.find((name) => name.startsWith(closed.result.events[0] ?? "")) ?? ""), "utf8"));
    assert.equal(event.data["x-continuing-promises"][0].claim_id, "keep-api");
  } finally { await repo.cleanup(); await origin.cleanup(); }
});

test("[B5] only the verifier can admit a failure and real GitRecords keeps it idempotently", async () => {
  const origin = await tmpRepo("b5-origin");
  const runner = await tmpRepo("b5-runner");
  try {
    origin.git(["config", "receive.denyCurrentBranch", "ignore"]);
    runner.git(["remote", "add", "origin", origin.path]);
    const store = new GitRecords(runner.path);
    const observation = { id: "failure-1", promiseId: "promise-1", kind: "failure" as const, source: "test:AB-1", observedAt: at };
    await assert.rejects(keepPromiseObservation(store, "CP-1234", observation, "builder"), (error: unknown) =>
      (error as { code?: string }).code === "TN-WORK-AUTHORITY");
    const first = await keepPromiseObservation(store, "CP-1234", observation, "verifier", context);
    const second = await keepPromiseObservation(store, "CP-1234", observation, "verifier", context);
    assert.equal(first.path, second.path);
    assert.equal(first.kept, true);
    const stored = JSON.parse((await store.read([first.path])).files[first.path] ?? "");
    assert.equal(stored.source, "test:AB-1");
    assert.equal(stored.actor, "verifier");
    const projected = await projectStoredPromise(store, "CP-1234", { id: "promise-1", promotedAt: "2026-12-23T23:00:00Z" }, at, context);
    assert.equal(projected.state, "defeated");
    assert.deepEqual(projected.observations, ["failure-1"]);
    await keepPromiseObservation(store, "CP-1234", { ...observation, id: "restore-1", kind: "restore" }, "verifier", context);
    assert.equal((await projectStoredPromise(store, "CP-1234", { id: "promise-1", promotedAt: "2026-12-23T23:00:00Z" }, at, context)).state, "defeated");
    await keepPromiseObservation(store, "CP-1234", { ...observation, id: "restore-2", kind: "restore", observedAt: "2026-12-24T00:01:00Z" }, "verifier", context);
    assert.equal((await projectStoredPromise(store, "CP-1234", { id: "promise-1", promotedAt: "2026-12-23T23:00:00Z" }, "2026-12-24T00:01:00Z", context)).state, "held");
  } finally { await runner.cleanup(); await origin.cleanup(); }
});

test("[B5] replacement and retirement require the owner and replacement needs fresh passing evidence", () => {
  const promise = { id: "promise-1", claim_id: "keep-api", owner: "Owner", proving_cases: ["AB-1"], promoted_at: at };
  const approval = { kind: "approve", actor: "Owner", proof: { strength: "forge-verified" }, at: "2026-12-24T00:10:00Z" };
  assert.equal(applyPromiseDecision(promise, { ...approval, name: "retire-promise" }).state, "retired");
  assert.throws(() => applyPromiseDecision(promise, { ...approval, name: "retire-promise", actor: "other" }), (error: unknown) =>
    (error as { code?: string }).code === "TN-WORK-AUTHORITY");
  assert.throws(() => applyPromiseDecision(promise, { ...approval, name: "replace-promise", replacement: { id: "new", proving_cases: ["AB-1"] } }),
    (error: unknown) => (error as { message?: string }).message?.includes("evidence") === true);
  assert.equal(applyPromiseDecision(promise, { ...approval, name: "replace-promise", replacement: { id: "new", proving_cases: ["AB-1"] },
    evidence: [{ case: "AB-1", passed: true, at: "2026-12-24T00:09:00Z" }] }).state, "replaced");
});

test("[B5] local owner decision retires a promoted promise through the real work command", async () => {
  const repo = await tmpRepo("b5-retire");
  try {
    await repo.write("tenet.yaml", "standard: 0.1.1\nlevel: observe\npaths: {records: tenet}\nowners: [{id: Owner, name: Owner}]\n");
    const folder = "tenet/packets/CP-1234-test";
    await repo.write(`${folder}/packet.yaml`, "id: CP-1234\ntitle: Test work\ntype: feature\nlane: quick\nstage: close\nstatus: done\nhistory: []\n");
    const promise = promoteContinuingPromises([declaration], close, true)[0]!;
    const closed = "01JDF000000000000000000004";
    await repo.write(`${folder}/events/${closed}.json`, JSON.stringify({ ...close, id: closed,
      data: { endpoint: "checked", "x-continuing-promises": [promise] } }));
    const request = "01JDF000000000000000000005";
    await repo.write(`${folder}/events/${request}.json`, JSON.stringify({ id: request, prev: [closed], type: "decision.requested",
      work: "CP-1234", time: "2026-12-24T00:05:00Z", by: "verifier", data: { name: "retire-promise", options: ["approve"], promise: promise.id } }));
    repo.git(["add", "."]);
    repo.git(["commit", "-qm", "fixture"]);
    const result = await workDecide("CP-1234", request, "approve", undefined, { cwd: repo.path, now: () => new Date("2026-12-24T00:10:00Z"), actor: "Owner" });
    const event = JSON.parse(await readFile(path.join(repo.path, folder, "events", result.result.events[0] + ".json"), "utf8"));
    assert.equal(event.data["x-continuing-promise"].state, "retired");
  } finally { await repo.cleanup(); }
});

test("[B5] real GitRecords keeps recorder promotion from an explicit claim in the same work stream", async () => {
  const origin = await tmpRepo("b5-recorder-origin");
  const runner = await tmpRepo("b5-recorder-runner");
  try {
    origin.git(["config", "receive.denyCurrentBranch", "ignore"]);
    runner.git(["remote", "add", "origin", origin.path]);
    const store = new GitRecords(runner.path);
    const claimEvent = { ...declaration, work: "pr-1" };
    assert.equal(await store.write({ tip: null, files: {} }, {
      [`works/pr-1/events/${claimEvent.id}.json`]: JSON.stringify(claimEvent) + "\n",
    }, "seed claim"), true);
    const acceptance = parseAcceptance("## Acceptance\n- [AB-1] The fixture passes");
    const head = "a".repeat(40);
    const card = { evaluation_id: "example", tested: { commit: head }, acceptance_digest: acceptance.digest,
      items: [{ id: "AB-1", result: "passed", coverage: "confirmed" }], tests: { report: "ok", total: 1, failed: 0, failing: [] },
      weakening: { found: false, not_checked: [] }, protected: [], workflow_changed: false, rules: [] };
    const now = new Date("2026-12-24T01:00:00Z");
    assert.equal(await keepRecord(store, {
      work: "pr-1", run: { id: "7", attempt: 1 }, at: now.toISOString(), startedAt: at, card: card as never,
      outcome: { run: { head, branch: "main", default_branch: "main", conclusion: "success" },
        pull: { number: 1, title: "Merged change", createdAt: "2026-12-23T23:00:00Z", mergedAt: at, mergeCommit: head, lastEditedAt: null },
        acceptance, touchesPacket: false, unavailable: false, checkFailedAfterPass: false, ruleModes: {}, level: "protect",
        now, signed: false },
    }, async () => {}), true);
    const files = (await store.read(["works/"])).files;
    const closed = Object.entries(files).filter(([name]) => name.startsWith("works/pr-1/events/"))
      .map(([, raw]) => JSON.parse(raw)).find((event) => event.type === "work.closed");
    assert.equal(closed.data["x-continuing-promises"][0].claim_id, "keep-api");
  } finally { await runner.cleanup(); await origin.cleanup(); }
});
