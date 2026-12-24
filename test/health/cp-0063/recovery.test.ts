import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { signReceipt } from "../../../dist/core/sign.js";
import { evidenceFilePath } from "../../../dist/verify/evidence.js";
import { replayIntegrations } from "../../../dist/verify/health-integration.js";

const oid = (digit: string) => digit.repeat(40);
const anchor = { commit: oid("0"), seq: 4 };
const first = oid("1");
const second = oid("2");
const at = (hours: number) => new Date(Date.parse("2026-12-23T00:00:00Z") + hours * 3_600_000);

const pair = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { signingKey: { private_key: privateKey, key_id: "recorder" }, verifyKey: { public_key: publicKey, key_id: "recorder" } };
};
const keys = pair();

/** A records or evidence store held in memory, with the same compare-and-swap rule. */
function store() {
  const files: Record<string, string> = {};
  let version = 0;
  const control = { refuseWrites: false };
  return {
    files, control,
    async read(paths: string[]) {
      return { tip: String(version), files: Object.fromEntries(paths.flatMap((name) => name in files ? [[name, files[name]!]] : [])) };
    },
    async write(snapshot: { tip: string | null }, written: Record<string, string>) {
      if (control.refuseWrites || snapshot.tip !== String(version)) return false;
      Object.assign(files, written);
      version += 1;
      return true;
    },
  };
}

const fact = (waivers: string[] = ["decision-1"]) => ({
  integrated_at: "2026-12-23T00:00:00Z", work_ids: ["pr-1"], evaluation_id: "evaluation-1", waiver_decision_ids: waivers,
});
const commit = (id: string, parent: string, known?: ReturnType<typeof fact>) =>
  ({ commit: id, first_parent: parent, ...known ? { fact: known } : {} });

function world() {
  const records = store();
  const evidence = store();
  const replay = (inventory: ReturnType<typeof commit>[], hours: number, extra: Record<string, unknown> = {}) =>
    replayIntegrations({ repository: "fixture/project", default_branch: "main", anchor, inventory, records, evidence,
      ...keys, now: at(hours), ...extra });
  return { records, evidence, replay };
}
const index = (records: ReturnType<typeof store>, id: string) => JSON.parse(records.files[`health/integrations/${id}.json`]!);
const states = (result: Awaited<ReturnType<typeof replayIntegrations>>) => result.integrations.map(({ state }) => state);

test("a missing waived integration stays unknown, is declined at 24 hours and never becomes waiver free", async () => {
  const { replay, records, evidence } = world();
  const found = await replay([commit(first, anchor.commit)], 1);
  assert.deepEqual(states(found), ["unknown"]);
  assert.deepEqual(found.head, anchor);
  assert.deepEqual(found.issues, [{ id: first, kind: "gap", areas: null, first_observed_at: at(1).toISOString() }]);
  assert.equal(index(records, first).first_observed_at, at(1).toISOString());
  assert.deepEqual(Object.keys(evidence.files), []);
  assert.deepEqual(states(await replay([commit(first, anchor.commit)], 24.9)), ["unknown"]);
  assert.deepEqual(states(await replay([commit(first, anchor.commit)], 25)), ["declined"]);
});

test("a late trusted receipt repairs the gap by replay and keeps the first observation", async () => {
  const { replay, records } = world();
  await replay([commit(first, anchor.commit)], 1);
  const repaired = await replay([commit(first, anchor.commit, fact()), commit(second, first, fact([]))], 40);
  assert.deepEqual(states(repaired), ["verified", "verified"]);
  assert.deepEqual(repaired.head, { commit: second, seq: 6 });
  assert.deepEqual(repaired.issues, []);
  assert.equal(repaired.integrations[0]!.first_observed_at, at(1).toISOString());
  assert.equal(index(records, first).first_observed_at, at(1).toISOString());
});

test("exact redelivery writes nothing, and a later run needs no facts", async () => {
  const { replay, records, evidence } = world();
  const inventory = [commit(first, anchor.commit, fact())];
  const once = await replay(inventory, 1);
  const before = JSON.stringify([records.files, evidence.files]);
  assert.deepEqual(await replay(inventory, 9), once);
  assert.deepEqual(await replay([commit(first, anchor.commit)], 90), once);
  assert.equal(JSON.stringify([records.files, evidence.files]), before);
});

test("a receipt that does not verify holds the commit and is not replaced", async () => {
  const { replay, evidence } = world();
  await replay([commit(first, anchor.commit, fact())], 1);
  const before = JSON.stringify(evidence.files);
  const other = pair();
  const held = await replay([commit(first, anchor.commit, fact())], 2, { verifyKey: other.verifyKey });
  assert.deepEqual(states(held), ["unknown"]);
  assert.deepEqual(held.head, anchor);
  assert.deepEqual(held.issues.map(({ kind }) => kind), ["provenance"]);
  assert.equal(JSON.stringify(evidence.files), before);
});

test("a competing tuple keeps the earlier receipt and stays reported", async () => {
  const { replay, evidence } = world();
  await replay([commit(first, anchor.commit, fact())], 1);
  const before = JSON.stringify(evidence.files);
  for (const inventory of [[commit(first, anchor.commit, fact([]))], [commit(first, anchor.commit)]]) {
    const result = await replay(inventory, 2);
    // Replay holds conflicting authority: the first receipt is kept, and it grants nothing.
    assert.deepEqual(states(result), ["unknown"]);
    assert.deepEqual(result.head, anchor);
    assert.deepEqual(result.issues, [{ id: first, kind: "provenance", areas: null }]);
  }
  assert.equal(JSON.stringify(evidence.files), before);
});

test("a receipt chained to another predecessor does not advance the head", async () => {
  const { replay } = world();
  await replay([commit(first, anchor.commit, fact()), commit(second, first, fact())], 1);
  // The first commit leaves the inventory, so the second receipt no longer descends from what precedes it.
  const result = await replay([commit(second, anchor.commit)], 2);
  assert.deepEqual(states(result), ["unknown"]);
  assert.deepEqual(result.head, anchor);
  assert.deepEqual(result.issues.map(({ kind }) => kind), ["provenance"]);
});

test("an interrupted index write keeps the receipt authority and the next run writes the index", async () => {
  const { replay, records, evidence } = world();
  records.control.refuseWrites = true;
  const interrupted = await replay([commit(first, anchor.commit, fact())], 1);
  // The signed receipt is the authority; the index is only a reminder of it.
  assert.deepEqual(states(interrupted), ["verified"]);
  assert.deepEqual(interrupted.head, { commit: first, seq: 5 });
  const signed = JSON.stringify(evidence.files);
  records.control.refuseWrites = false;
  const finished = await replay([commit(first, anchor.commit, fact())], 30);
  assert.deepEqual(states(finished), ["verified"]);
  assert.equal(finished.integrations[0]!.first_observed_at, at(1).toISOString());
  assert.equal(JSON.stringify(evidence.files), signed);
});

test("without a trusted time or a signing key the integration stays unknown", async () => {
  const { replay, evidence } = world();
  const untimed = await replay([commit(first, anchor.commit, { ...fact(), integrated_at: "" })], 1);
  assert.deepEqual(states(untimed), ["unknown"]);
  const unsigned = await replay([commit(first, anchor.commit, fact())], 2, { signingKey: undefined });
  assert.deepEqual(states(unsigned), ["unknown"]);
  assert.deepEqual(Object.keys(evidence.files), []);
});

test("an index that points at no receipt grants nothing", async () => {
  const { replay, records, evidence } = world();
  await replay([commit(first, anchor.commit, fact())], 1);
  for (const name of Object.keys(evidence.files)) delete evidence.files[name];
  const result = await replay([commit(first, anchor.commit)], 2);
  assert.deepEqual(states(result), ["unknown"]);
  assert.deepEqual(result.issues.map(({ kind }) => kind), ["provenance"]);
  assert.ok(records.files[`health/integrations/${first}.json`]);
});

test("a first observation that was never written starts no deadline", async () => {
  const { replay, records } = world();
  records.control.refuseWrites = true;
  const result = await replay([commit(first, anchor.commit)], 1);
  assert.deepEqual(result.issues, [{ id: first, kind: "gap", areas: null, first_observed_at: null }]);
});

test("an inventory with a hole in it does not advance the head", async () => {
  const { replay } = world();
  const result = await replay([commit(second, first, fact())], 1);
  assert.deepEqual(states(result), ["unknown"]);
  assert.deepEqual(result.head, anchor);
  assert.deepEqual(result.issues.map(({ kind }) => kind), ["provenance"]);
});

test("two recorders at once both finish, and the losing receipt stays recorded", async () => {
  const { records, evidence, replay } = world();
  // Both recorders read the evidence store before either has written to it.
  const read = evidence.read;
  let reads = 0;
  let release!: () => void;
  const both = new Promise<void>((resolve) => { release = resolve; });
  evidence.read = async (paths: string[]) => {
    const snapshot = await read(paths);
    if (++reads <= 2) { if (reads === 2) release(); await both; }
    return snapshot;
  };
  const calls = await Promise.allSettled([
    replay([commit(first, anchor.commit, fact())], 1), replay([commit(first, anchor.commit, fact([]))], 1),
  ]);
  assert.deepEqual(calls.map(({ status }) => status), ["fulfilled", "fulfilled"]);
  assert.equal(index(records, first).conflicts.length, 1);
  const later = await replay([commit(first, anchor.commit)], 3);
  assert.deepEqual(later.issues, [{ id: first, kind: "provenance", areas: null }]);
});

test("only a whole work.integrated version 1 receipt is accepted", async () => {
  const data = { schema_version: 1, repository: "fixture/project", default_branch: "main", integration_commit: first,
    first_parent_commit: anchor.commit, prev_integration_commit: anchor.commit, seq: 5,
    integrated_at: at(0).toISOString(), first_observed_at: at(1).toISOString(), work_ids: ["pr-1"],
    evaluation_id: "evaluation-1", waiver_decision_ids: [],
    evidence_store_path: `refs/tenet/evidence/${first}/work-integrated.json` };
  const receipt = { type: "work.integrated", id: "work-integrated", subject: first, data };
  const { waiver_decision_ids: _, ...unwaived } = data;
  for (const wrong of [{ ...receipt, type: "not-work-integrated" }, { ...receipt, subject: second },
    { ...receipt, data: { ...data, schema_version: 2 } }, { ...receipt, data: unwaived },
    { ...receipt, data: { ...data, work_ids: "pr-1" } }, { ...receipt, data: { ...data, extra: true } },
    { ...receipt, data: { ...data, integrated_at: "yesterday" } }]) {
    const { evidence, replay } = world();
    const signed = signReceipt(wrong, keys.signingKey);
    // Kept where the integration receipt would be, whatever subject it names.
    const path = `refs/tenet/evidence/${first}/work-integrated.json`;
    evidence.files[evidenceFilePath(path)] = JSON.stringify(signed);
    const result = await replay([commit(first, anchor.commit)], 2);
    assert.deepEqual(result.head, anchor, JSON.stringify(wrong));
    assert.deepEqual(result.issues.map(({ kind }) => kind), ["provenance"]);
  }
});

test("a competing receipt stops the head, also under a later clean merge", async () => {
  const { replay } = world();
  await replay([commit(first, anchor.commit, fact())], 1);
  const later = [commit(first, anchor.commit, fact([])), commit(second, first, fact())];
  for (const inventory of [later, [commit(first, anchor.commit), commit(second, first)]]) {
    const result = await replay(inventory, 2);
    assert.deepEqual(states(result), ["unknown", "verified"]);
    assert.deepEqual(result.head, anchor);
    assert.deepEqual(result.issues, [{ id: first, kind: "provenance", areas: null }]);
  }
});

test("a read-only replay uses a trusted receipt that has no index entry, and nothing else", async () => {
  const { replay, records } = world();
  await replay([commit(first, anchor.commit, fact())], 1);
  delete records.files[`health/integrations/${first}.json`];
  records.control.refuseWrites = true;
  const read = await replay([commit(first, anchor.commit), commit(second, first)], 30);
  assert.deepEqual(states(read), ["verified", "unknown"]);
  assert.deepEqual(read.head, { commit: first, seq: 5 });
  assert.equal(read.integrations[0]!.first_observed_at, at(1).toISOString());
  assert.deepEqual(read.issues, [{ id: second, kind: "gap", areas: null, first_observed_at: null }]);
  // A competing delivery that cannot be stored still holds the commit.
  const competing = await replay([commit(first, anchor.commit, fact([]))], 30);
  assert.deepEqual(states(competing), ["declined"]); // held, and first seen 29 hours ago
  assert.deepEqual(competing.head, anchor);
  assert.deepEqual(competing.issues, [{ id: first, kind: "provenance", areas: null }]);
  assert.equal(competing.integrations[0]!.reason, "a competing receipt was delivered and could not be recorded");
  assert.deepEqual(Object.keys(records.files), []);
});

test("a competing digest survives a write that another recorder beat", async () => {
  const { replay, records } = world();
  await replay([commit(first, anchor.commit, fact())], 1);
  const write = records.write;
  let refusals = 2;
  records.write = async (snapshot, files) => refusals-- > 0 ? false : write(snapshot, files);
  await replay([commit(first, anchor.commit, fact([]))], 2);
  assert.equal(index(records, first).conflicts.length, 1);
});
