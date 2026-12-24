import assert from "node:assert/strict";
import { cp, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { applyPromiseDecision, keepPromiseObservation, projectStoredPromise } from "../../dist/verify/promise-records.js";
import { GitRecords } from "../../dist/verify/records.js";
import { workAssign, workResult } from "../../dist/work/assignments.js";
import { continuingPromiseImpact } from "../../dist/verify/continuing-promises.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const at = "2026-12-24T01:00:00Z";

test("[AB-1] recorder is not a verifier and old recorder observations cannot defeat a promise", async (t) => {
  const origin = await tmpRepo("b5-actor-origin");
  const repo = await tmpRepo("b5-actor");
  t.after(origin.cleanup);
  t.after(repo.cleanup);
  origin.git(["config", "receive.denyCurrentBranch", "ignore"]);
  repo.git(["remote", "add", "origin", origin.path]);
  const store = new GitRecords(repo.path);
  const observation = { id: "old", promiseId: "promise", kind: "failure" as const, source: "audit:1", observedAt: at };
  await assert.rejects(keepPromiseObservation(store, "CP-1234", observation, "tenet-recorder"),
    (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY");
  const path = `promises/CP-1234/observations/${"a".repeat(64)}.json`;
  assert.equal(await store.write({ tip: null, files: {} }, { [path]: JSON.stringify({ ...observation, actor: "tenet-recorder" }) + "\n" }, "old"), true);
  await assert.rejects(projectStoredPromise(store, "CP-1234", { id: "promise", promotedAt: "2026-12-24T00:00:00Z" }, at),
    (error: unknown) => (error as { code?: string }).code === "TN-SCHEMA");
});

test("[AB-2] owner IDs and forge accounts identify the same owner for promise decisions", () => {
  const promise = { id: "promise", owner: "owner-id", proving_cases: ["AB-1"], promoted_at: "2026-12-24T00:00:00Z" };
  const owners = [{ id: "owner-id", name: "Owner", forge_accounts: ["owner-login"] }];
  assert.equal(applyPromiseDecision(promise, { name: "retire-promise", kind: "approve", actor: "owner-login",
    at, proof: { strength: "forge-verified" }, owners }).state, "retired");
  assert.throws(() => applyPromiseDecision(promise, { name: "retire-promise", kind: "approve", actor: "other",
    at, proof: { strength: "forge-verified" }, owners }), (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY");
});

test("[AB-3] verifier work results admit promise observations and builder results cannot", async (t) => {
  const repo = await tmpRepo("b5-verifier-result");
  const origin = await tmpRepo("b5-verifier-origin");
  t.after(repo.cleanup);
  t.after(origin.cleanup);
  origin.git(["config", "receive.denyCurrentBranch", "ignore"]);
  repo.git(["remote", "add", "origin", origin.path]);
  await cp(path.resolve("kit"), path.join(repo.path, "kit"), { recursive: true });
  const loop = path.join(repo.path, "kit", "loops", "build.yaml");
  await writeFile(loop, (await readFile(loop, "utf8")) +
    "  - {id: verify, kind: agent, card: verifier, inputs: [], outputs: [result], tools: read-only}\n");
  await repo.write("tenet.yaml", "standard: 0.1.1\nkit_path: kit\nlevel: observe\npaths: {records: tenet}\n");
  await repo.write("tenet/packets/CP-1234-test/packet.yaml",
    "id: CP-1234\ntitle: Test work\ntype: feature\nlane: quick\nstage: build\nstatus: active\nhistory: []\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "fixture"]);
  const store = new GitRecords(repo.path);
  const data = { kind: "x-promise-observation", "x-id": "observation-1", "x-promise": "promise",
    "x-kind": "failure", "x-source": "audit:1", "x-observed-at": at };
  const submit = async (step: string) => {
    const assignment = (await workAssign("CP-1234", { step }, { cwd: repo.path, actor: step === "work" ? "Builder" : "Verifier" })).result;
    assert.equal(assignment.assignment.step, step);
    assert.equal(path.basename(assignment.path), `build-${step}-1.json`);
    assert.ok((await readdir(path.join(repo.path, ".tenet/runs/CP-1234/assignments"))).includes(path.basename(assignment.path)));
    await repo.write(".tenet/result.json", JSON.stringify({ work: "CP-1234", step, attempt: assignment.assignment.attempt,
      assignment_digest: assignment.digest, outputs: [], proposed_events: [{ type: "evidence.recorded", data }] }));
    return workResult("CP-1234", ".tenet/result.json", { cwd: repo.path, actor: step === "work" ? "Builder" : "Verifier", promiseStore: store });
  };
  await assert.rejects(submit("work"), (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY");
  const admitted = await submit("verify");
  assert.equal(admitted.result.accepted, true);
  const global = await store.read(["promises/CP-1234/observations/"]);
  const value = Object.values(global.files).map((raw) => JSON.parse(raw))[0];
  assert.equal(value?.actor, "verifier");
  assert.equal(value?.source, "audit:1");
});

test("[AB-4] a null area list is unknown rather than unaffected", () => {
  assert.equal(continuingPromiseImpact({ area: { name: "src" } }, { areas: null } as never), "unknown");
});
