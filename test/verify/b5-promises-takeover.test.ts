import assert from "node:assert/strict";
import test from "node:test";
import { applyPromiseDecision, keepPromiseObservation, projectStoredPromise } from "../../dist/verify/promise-records.js";
import { GitRecords } from "../../dist/verify/records.js";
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
