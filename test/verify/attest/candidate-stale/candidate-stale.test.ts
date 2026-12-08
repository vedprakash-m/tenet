import assert from "node:assert/strict";
import { test } from "node:test";
import { buildVerify } from "../../build.ts";
import { provenanceFixture } from "../record-fixtures.ts";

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
  const retry = memoryStore();
  await recordCandidate(retry, { ...base, verification: "failed" });
  await assert.rejects(
    recordCandidate(retry, { ...base, verification: "verified" }),
    /different content/,
  );
  assert.equal(JSON.parse(retry.files[candidateRecordPath(base)]).status, "failed");
  await assert.rejects(
    recordCandidate(memoryStore(), { ...base, member_work: [] }),
    /invalid candidate work list/,
  );
  const alreadyVerified = memoryStore();
  await recordCandidate(alreadyVerified, base);
  await assert.rejects(
    recordCandidate(alreadyVerified, { ...base, verification: "failed" }),
    /different content/,
  );
  const alreadyStale = memoryStore();
  await recordCandidate(alreadyStale, { ...base, superseded_by: "c".repeat(40) });
  await assert.rejects(recordCandidate(alreadyStale, base), /different content/);
  assert.throws(() => candidateRecordPath({ ...base, candidate_id: "." }), /invalid candidate ID/);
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
  assert.throws(() => candidateRecordPath({ ...base, candidate_id: ".." }), /invalid candidate ID/);
});

test("the recorder binds member work and publishes a verified merge-group candidate", async (t) => {
  const { results, head, calls, records } = await provenanceFixture(t, "merge-group");
  assert.equal(results[0].conclusion, "success");
  assert.ok(calls.every((revision) => revision === head));
  const path = candidateRecordPath({
    candidate_id: "candidate-1",
    candidate_revision: head,
  });
  assert.equal(JSON.parse(records[path]).status, "verified");
  assert.deepEqual(JSON.parse(records[path]).member_work, ["pr-7"]);
});

test("a superseded live merge ref remains stale without authority", async (t) => {
  const { results, head, records } = await provenanceFixture(t, "merge-group", {
    candidateRevision: "f".repeat(40),
  });
  assert.ok(results[0].card.degraded.includes("merge-candidate-stale"));
  const path = candidateRecordPath({
    candidate_id: "candidate-1",
    candidate_revision: head,
  });
  assert.equal(JSON.parse(records[path]).status, "stale");
});

test("multi-member merge acceptance is parsed for every member", async (t) => {
  const { results } = await provenanceFixture(t, "merge-group", {
    memberWork: ["pr-7", "pr-8"],
    acceptanceBodies: {
      7: "## Acceptance\n- [AB-1] A checked behavior\n",
      8: "## Acceptance\n- [AB-2] Another checked behavior\n",
    },
  });
  assert.equal(results[0].conclusion, "success");
  assert.deepEqual(results[0].card.items.map(({ id, result }) => [id, result]), [
    ["AB-1", "passed"],
    ["AB-2", "passed"],
  ]);
});

test("candidate acceptance keeps PR-local acceptance IDs without cross-PR duplicates", async (t) => {
  const { results } = await provenanceFixture(t, "merge-group", {
    memberWork: ["pr-7", "pr-8"],
    acceptanceBodies: {
      7: "## Acceptance\n- [AB-1] First member check\n",
      8: "## Acceptance\n- [AB-1] Second member check\n",
    },
  });
  assert.equal(results[0].card.items.filter(({ id }) => id === "AB-1").length, 2);
  assert.deepEqual(
    results[0].card.items.filter(({ id }) => id === "AB-1").map(({ text }) => text),
    ["First member check", "Second member check"],
  );
  assert.equal(results[0].card.degraded.some((value) => value.includes("TN-ACC-DUP-ID")), false);
});

test("missing fixed-candidate metadata fails closed", async (t) => {
  const { results } = await provenanceFixture(t, "merge-group", {
    omitCandidateRef: true,
    level: "verify",
  });
  assert.equal(results[0].conclusion, "failure");
  assert.ok(results[0].card.degraded.includes("not checked: merge candidate binding unavailable"));
});

test("invalid candidate IDs fail before member or ref processing", async (t) => {
  const { results, memberFetches, records } = await provenanceFixture(t, "merge-group", {
    candidateId: "../escape",
    level: "verify",
  });
  assert.equal(results[0].conclusion, "failure");
  assert.equal(memberFetches, 0);
  assert.ok(results[0].card.degraded.includes("not checked: merge candidate binding unavailable"));
  assert.equal(Object.keys(records).some((path) => path.startsWith("candidates/")), false);
});

test("matrix shards must carry the same candidate binding", async (t) => {
  const { results } = await provenanceFixture(t, "merge-group", {
    candidateMetadataMismatch: true,
    level: "verify",
  });
  assert.equal(results[0].conclusion, "failure");
  assert.ok(results[0].card.degraded.includes("not checked: bundle refused (TN-RECORD-BUNDLE)"));
});

test("candidate metadata is refused on pull-request test bundles", async (t) => {
  const { results } = await provenanceFixture(t, "fork", {
    forceCandidateMetadata: true,
    level: "verify",
  });
  assert.ok(results.every((result) => result.conclusion === "failure"));
  assert.ok(results.every((result) =>
    result.card.degraded.includes("not checked: bundle refused (TN-RECORD-BUNDLE)")));
  assert.ok(results.every((result) => result.card.tests.total === 0));
});

test("a non-PR candidate cannot hide behind tested.kind head", async (t) => {
  const { results, records } = await provenanceFixture(t, "merge-group", {
    candidateKindHead: true,
    level: "verify",
  });
  assert.equal(results[0].conclusion, "failure");
  assert.ok(results[0].card.degraded.includes("not checked: bundle refused (TN-RECORD-BUNDLE)"));
  assert.equal(Object.keys(records).some((path) => path.startsWith("candidates/")), false);
});

test("every merge member needs its own acceptance block at verify", async (t) => {
  const { results } = await provenanceFixture(t, "merge-group", {
    level: "verify",
    memberWork: ["pr-7", "pr-8"],
    acceptanceBodies: {
      7: "## Acceptance\n- [AB-1] A checked behavior\n",
      8: "A refactor without an acceptance block.\n",
    },
  });
  assert.equal(results[0].conclusion, "failure");
  assert.equal(results[0].card.items.length, 1);
  assert.ok(results[0].card.degraded.some((value) => value.includes("TN-ACC-MISSING-ID")));
});
