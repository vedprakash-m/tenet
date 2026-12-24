import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { keepHealthBaseline, overlayPath } from "../../../dist/verify/health-tighten.js";

// Plan row CP-0062: parallel default-branch runs tighten without clobbering change-policy resets. A run whose reviewed
// floor predates a reset (a late or re-run main check) must not write anything over the newer epoch.
const pair = generateKeyPairSync("ed25519");
const key = { key_id: "health-key", private_key: pair.privateKey, public_key: pair.publicKey };
const fp = "sha256:" + "1".repeat(64);
const identity = { tool: "checker", tool_version: "1.0.0", config_digest: "sha256:" + "a".repeat(64), scope_digest: "sha256:" + "b".repeat(64) };
const floorOf = (count: number, reset_seq: number) => ({ sha256: String(reset_seq).repeat(64), baseline: { schema_version: 1 as const,
  entries: { "payments::payment-health": { area: "payments", indicator: "payment-health", kind: "finding_set" as const,
    ...identity, allowed_counts: { [fp]: count }, reset_seq } } } });

function memoryStore() {
  const files: Record<string, string> = {};
  let version = 0;
  let beforeWrite: (() => Promise<unknown>) | undefined;
  return {
    files,
    race(action: () => Promise<unknown>) { beforeWrite = action; },
    read: async () => ({ tip: String(version), files: { ...files } }),
    write: async (snapshot: { tip: string | null }, changed: Record<string, string>) => {
      const action = beforeWrite;
      beforeWrite = undefined;
      if (action) await action();
      if (snapshot.tip !== String(version)) return false;
      Object.assign(files, changed);
      version += 1;
      return true;
    },
  };
}

const keep = (records: ReturnType<typeof memoryStore>, evidence: ReturnType<typeof memoryStore>,
  floor: ReturnType<typeof floorOf>, main: string, count: number) =>
  keepHealthBaseline({ records, evidence, key, repository: "example/repo", floor, wait: async () => {},
    admitted: { main_commit: main.repeat(40), gates: { protected_tip: true, policy_resolved: true, evidence_proved: true,
      run_complete: true, waived: false }, observations: { "payments::payment-health": { status: "holding", mode: "enforce",
      kind: "finding_set", scope: "area", identity, limits: { allowed_counts: { [fp]: count } } } } } });

test("[R-175] a run older than a reset writes nothing over the new epoch", async () => {
  const records = memoryStore();
  const evidence = memoryStore();
  assert.equal((await keep(records, evidence, floorOf(5, 1), "b", 5)).status, "applied");
  const overlay = records.files[overlayPath];
  const kept = Object.keys(evidence.files).length;
  const late = await keep(records, evidence, floorOf(4, 0), "a", 1);
  assert.equal(late.status, "refused");
  assert.equal(late.status === "refused" && late.refusal.reason, "observation predates the current reset epoch");
  assert.equal(records.files[overlayPath], overlay);
  assert.equal(Object.keys(evidence.files).length, kept);
});

test("[R-175] a reset that wins the swap is not tightened by the older run that lost it", async () => {
  const records = memoryStore();
  const evidence = memoryStore();
  assert.equal((await keep(records, evidence, floorOf(4, 0), "a", 4)).status, "applied");
  records.race(() => keep(records, evidence, floorOf(6, 1), "c", 6));
  const lost = await keep(records, evidence, floorOf(4, 0), "b", 2);
  assert.equal(lost.status, "refused");
  const entry = JSON.parse(records.files[overlayPath] ?? "{}").entries["payments::payment-health"];
  assert.equal(entry.reset_seq, 1);
  assert.deepEqual(entry.allowed_counts, { [fp]: 6 });
});
