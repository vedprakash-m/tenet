import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { jcs, sha256 } from "../../../dist/core/hash.js";
import {
  keepHealthBaseline, overlayPath, recoverHealthBaseline, snapshotDigest, snapshotId, verifySnapshotReceipt,
} from "../../../dist/verify/health-tighten.js";

// The CP-0062 writer on the CP-0046 stores: each snapshot is signed and kept in the evidence store before one
// compare-and-swap on the records ref activates it; recovery replays the signed chain from the evidence store.
const repository = "example/repo";
const pair = generateKeyPairSync("ed25519");
const key = { key_id: "health-key", private_key: pair.privateKey, public_key: pair.publicKey };
const fp = (n: number) => "sha256:" + String(n).repeat(64);
const identity = { tool: "checker", tool_version: "1.0.0", config_digest: "sha256:" + "a".repeat(64), scope_digest: "sha256:" + "b".repeat(64) };
const entry = (counts: Record<string, number>, reset_seq?: number) => ({ area: "payments", indicator: "payment-health",
  kind: "finding_set" as const, ...identity, allowed_counts: counts, ...(reset_seq === undefined ? {} : { reset_seq }) });
const floorOf = (counts: Record<string, number>, reset_seq?: number) => {
  const baseline = { schema_version: 1 as const, entries: { "payments::payment-health": entry(counts, reset_seq) } };
  return { sha256: sha256(JSON.stringify(baseline)), baseline };
};
const gates = { protected_tip: true, policy_resolved: true, evidence_proved: true, run_complete: true, waived: false };
const observed = (counts: Record<string, number>, status = "holding") => ({ "payments::payment-health": {
  status, mode: "enforce", kind: "finding_set", scope: "area", identity, limits: { allowed_counts: counts } } });
const commit = (c: string) => c.repeat(40);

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

const keep = (records: ReturnType<typeof memoryStore>, evidence: ReturnType<typeof memoryStore>, floor: ReturnType<typeof floorOf>,
  main: string, counts: Record<string, number>, extra: Record<string, unknown> = {}) =>
  keepHealthBaseline({ records, evidence, key, repository, floor, wait: async () => {},
    admitted: { main_commit: commit(main), gates, observations: observed(counts), ...extra } });

test("[R-175] a default-branch tighten is signed into evidence before the records swap activates it", async () => {
  const records = memoryStore();
  const evidence = memoryStore();
  const floor = floorOf({ [fp(1)]: 4, [fp(2)]: 2 });
  const first = await keep(records, evidence, floor, "a", { [fp(1)]: 3, [fp(2)]: 2 });
  assert.equal(first.status, "applied");
  if (first.status !== "applied") return;
  assert.deepEqual(JSON.parse(records.files[overlayPath] ?? "{}"), first.overlay);
  const [stored] = Object.values(evidence.files);
  assert.ok(stored);
  const signed = JSON.parse(stored);
  const { id, subject_digest: _subject, ...body } = signed.receipt;
  assert.equal(body.repository, repository);
  assert.equal(id, snapshotId(body));
  assert.notEqual(id, snapshotId({ ...body, repository: "other/repo" }));
  assert.match(id, /^health-baseline-[0-9a-f]{64}$/);
  assert.equal(first.overlay.snapshot_sha256, "sha256:" + sha256(jcs(signed.receipt)));
  assert.notEqual(first.overlay.snapshot_sha256, "sha256:" + sha256(jcs(body)));
  assert.equal(Object.keys(evidence.files)[0]?.endsWith(`/${id}.json`), true);
  // The same commit observed again is idempotent and writes nothing.
  const again = await keep(records, evidence, floor, "a", { [fp(1)]: 3, [fp(2)]: 2 });
  assert.deepEqual(again, { status: "unchanged", reason: "no-change" });
  assert.equal(Object.keys(evidence.files).length, 1);
});

test("[R-175] a lost swap re-reads and recomputes, so parallel runs never loosen the overlay", async () => {
  const records = memoryStore();
  const evidence = memoryStore();
  const floor = floorOf({ [fp(1)]: 4 });
  // Run B wins the race between run A's read and write: A re-reads B's overlay and recomputes from it.
  let raced: Awaited<ReturnType<typeof keep>> | undefined;
  records.race(async () => { raced = await keep(records, evidence, floor, "b", { [fp(1)]: 1 }); });
  const a = await keep(records, evidence, floor, "a", { [fp(1)]: 2 });
  assert.equal(raced?.status, "applied");
  // A's proposal of 2 is now a rise over B's 1 and is refused; the overlay keeps 1.
  assert.equal(a.status, "refused");
  assert.equal(a.status === "refused" && a.refusal.reason, "sibling-key expansion");
  const overlay = JSON.parse(records.files[overlayPath] ?? "{}");
  assert.equal(overlay.entries["payments::payment-health"].allowed_counts[fp(1)], 1);
});

test("[R-175] the writer catches an overlay up after two reset epochs before one eligible run", async () => {
  const records = memoryStore();
  const evidence = memoryStore();
  const firstFloor = floorOf({ [fp(1)]: 4 }, 1);
  const first = await keep(records, evidence, firstFloor, "a", { [fp(1)]: 3 });
  assert.equal(first.status, "applied");
  const jumpedFloor = floorOf({ [fp(1)]: 4 }, 3);
  const applied = await keep(records, evidence, jumpedFloor, "b", { [fp(1)]: 2 });
  assert.equal(applied.status, "applied");
  if (applied.status !== "applied") return;
  assert.equal(applied.overlay.entries["payments::payment-health"]?.reset_seq, 3);
  assert.deepEqual(applied.overlay.entries["payments::payment-health"]?.allowed_counts, { [fp(1)]: 2 });
});

test("[R-175] ineligible runs, unsigned snapshots, lost evidence and exhausted retries keep the overlay", async () => {
  const floor = floorOf({ [fp(1)]: 4 });
  const ineligible = await keepHealthBaseline({ records: memoryStore(), evidence: memoryStore(), key, repository, floor,
    wait: async () => {}, admitted: { main_commit: commit("c"), gates: { ...gates, evidence_proved: false }, observations: observed({ [fp(1)]: 1 }) } });
  assert.deepEqual(ineligible, { status: "unchanged", reason: "ineligible" });
  const records = memoryStore();
  const unsigned = await keepHealthBaseline({ records, evidence: memoryStore(), key: { key_id: "none" }, repository, floor,
    wait: async () => {}, admitted: { main_commit: commit("c"), gates, observations: observed({ [fp(1)]: 1 }) } });
  assert.equal(unsigned.status === "refused" && unsigned.refusal.reason, "unsigned");
  assert.equal(records.files[overlayPath], undefined);
  const lostEvidence = { read: async () => ({ tip: null, files: {} }), write: async () => false };
  const notKept = await keepHealthBaseline({ records, evidence: lostEvidence, key, repository, floor, wait: async () => {},
    admitted: { main_commit: commit("c"), gates, observations: observed({ [fp(1)]: 1 }) } });
  assert.equal(notKept.status === "refused" && notKept.refusal.reason, "evidence-not-kept");
  assert.equal(records.files[overlayPath], undefined);
  const busy = { ...memoryStore(), write: async () => false };
  const stale = await keepHealthBaseline({ records: busy, evidence: memoryStore(), key, repository, floor, wait: async () => {},
    admitted: { main_commit: commit("c"), gates, observations: observed({ [fp(1)]: 1 }) } });
  assert.deepEqual(stale.status === "refused" && stale.refusal, { reason: "cas-stale", code: null });
  const damaged = memoryStore();
  damaged.files[overlayPath] = "{not json";
  const invalid = await keep(damaged, memoryStore(), floor, "c", { [fp(1)]: 1 });
  assert.equal(invalid.status === "refused" && invalid.refusal.reason, "invalid-overlay");
  assert.equal(damaged.files[overlayPath], "{not json");
});

test("[R-175] the overlay is recovered from the signed snapshots kept in the evidence store", async () => {
  const records = memoryStore();
  const evidence = memoryStore();
  const floor = floorOf({ [fp(1)]: 4 });
  await keep(records, evidence, floor, "a", { [fp(1)]: 3 });
  const last = await keep(records, evidence, floor, "b", { [fp(1)]: 2 });
  assert.equal(last.status, "applied");
  const kept = Object.values(evidence.files).map((raw) => JSON.parse(raw));
  const snapshots = kept.map((signed) => {
    const { id: _id, subject_digest: _subject, ...snapshot } = signed.receipt;
    return { snapshot, snapshot_sha256: snapshotDigest(snapshot), signed };
  });
  const verify = verifySnapshotReceipt(key, repository);
  const recovered = recoverHealthBaseline(floor, null, snapshots, verify);
  assert.equal(recovered.status, "recovered");
  assert.deepEqual(recovered.status === "recovered" && recovered.overlay, last.status === "applied" && last.overlay);
  assert.equal(recovered.status === "recovered" && recovered.chain.length, 2);
  // Another key, another repository or an edited payload does not verify.
  const other = generateKeyPairSync("ed25519");
  assert.equal(recoverHealthBaseline(floor, null, snapshots, verifySnapshotReceipt({ key_id: "health-key", public_key: other.publicKey }, repository)).status, "unknown");
  assert.equal(recoverHealthBaseline(floor, null, snapshots, verifySnapshotReceipt(key, "other/repo")).status, "unknown");
  const [first] = snapshots;
  assert.ok(first);
  const edited = { ...first, snapshot: { ...first.snapshot, main_commit: commit("f") } };
  edited.snapshot_sha256 = snapshotDigest(edited.snapshot);
  assert.equal(recoverHealthBaseline(floor, null, [edited, ...snapshots.slice(1)], verify).status, "unknown");
});

test("[R-175] recovery applies a verified snapshot across two reset epochs", async () => {
  const records = memoryStore();
  const evidence = memoryStore();
  const firstFloor = floorOf({ [fp(1)]: 4 }, 1);
  const first = await keep(records, evidence, firstFloor, "a", { [fp(1)]: 3 });
  assert.equal(first.status, "applied");
  if (first.status !== "applied") return;
  const jumpedFloor = floorOf({ [fp(1)]: 4 }, 3);
  const last = await keep(records, evidence, jumpedFloor, "b", { [fp(1)]: 2 });
  assert.equal(last.status, "applied");
  if (last.status !== "applied") return;
  const signed = Object.values(evidence.files).map((raw) => JSON.parse(raw)).at(-1);
  assert.ok(signed);
  const { id: _id, subject_digest: _subject, ...snapshot } = signed.receipt;
  const recovered = recoverHealthBaseline(jumpedFloor, first.overlay, [{
    snapshot,
    snapshot_sha256: snapshotDigest(snapshot),
    signed,
  }], verifySnapshotReceipt(key, repository));
  assert.equal(recovered.status, "recovered");
  assert.deepEqual(recovered.status === "recovered" && recovered.overlay, last.overlay);
  assert.equal(recovered.status === "recovered" && recovered.overlay?.entries["payments::payment-health"]?.reset_seq, 3);
});
