import assert from "node:assert/strict";
import { test } from "node:test";
import { buildVerify } from "../../build.ts";

buildVerify();
const { candidateRecordPath, recordCandidate } = await import("../../../../dist/verify/attest.js");

function memoryStore(failures = 0) {
  let failed = 0;
  const files: Record<string, string> = {};
  let version = 0;
  return {
    files,
    read: async () => ({ tip: String(version), files: { ...files } }),
    write: async (snapshot: { tip: string }, changed: Record<string, string>) => {
      if (failed < failures) {
        failed += 1;
        return false;
      }
      if (snapshot.tip !== String(version)) return false;
      Object.assign(files, changed);
      version += 1;
      return true;
    },
  };
}

const base = {
  repository: "fixture/project",
  candidate_id: "group-1",
  candidate_revision: "a".repeat(40),
  target_revision: "b".repeat(40),
  member_work: ["pr-2", "pr-1"],
};

test("candidate records bind the exact revision and retry immutable writes", async () => {
  const store = memoryStore(2);
  assert.equal(await recordCandidate(store, base, async () => {}), true);
  assert.equal(await recordCandidate(store, base, async () => {}), true);
  const path = candidateRecordPath(base);
  assert.equal(path, `candidates/group-1/${"a".repeat(40)}.json`);
  assert.deepEqual(JSON.parse(store.files[path]), {
    schema_version: 1,
    ...base,
    member_work: ["pr-1", "pr-2"],
    status: "verified",
  });
  await assert.rejects(recordCandidate(store, { ...base, member_work: ["pr-3"] }), /different content/);
});

test("superseded candidates and incomplete observations have no authority", async () => {
  const stale = memoryStore();
  await recordCandidate(stale, { ...base, superseded_by: "c".repeat(40) });
  assert.equal(JSON.parse(stale.files[candidateRecordPath(base)]).status, "stale");

  const incomplete = memoryStore();
  await recordCandidate(incomplete, {
    ...base,
    required_observations: ["candidate", "policy"],
    observations: ["candidate"],
  });
  assert.equal(JSON.parse(incomplete.files[candidateRecordPath(base)]).status, "failed");
});
