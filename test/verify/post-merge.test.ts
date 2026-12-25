import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { planPostMerge } from "../../dist/verify/post-merge.js";
import { mergedPromiseObservations } from "../../dist/verify/promise-records.js";

const commit = "a".repeat(40);
const parent = "b".repeat(40);
const now = "2026-12-24T12:00:00Z";
const base = {
  repository: "example/repo", defaultBranch: "main", commit, firstParent: parent, at: now, policyRevision: "sha256:" + "c".repeat(64),
  integration: { commit, firstParent: parent, work: ["CP-9001"], testedCommit: commit, source: "signed",
    repository: "example/repo", defaultBranch: "main", evaluationId: "evaluation-1", trusted: true },
  work: [{ id: "CP-9001", builder: "builder-a", verifier: "verifier-a", claims: [], promises: [] }],
  changes: { paths: ["src/a.ts"] }, evidence: [], receipts: [],
};
const claim = { id: "C1", class: "outcome", scope: "region-a" };
const promise = { id: "P1", scope: { paths: ["src/a.ts"] }, provingCases: ["A-1"] };
const fixtureWork = base.work[0];
assert.ok(fixtureWork);

test("[AB-1] post-merge planner refuses open or wrong revisions", () => {
  for (const input of [
    { ...base, integration: undefined },
    { ...base, integration: { ...base.integration, commit: parent } },
    { ...base, integration: { ...base.integration, firstParent: commit } },
    { ...base, integration: { ...base.integration, testedCommit: parent } },
    { ...base, integration: { ...base.integration, trusted: false } },
    { ...base, integration: { ...base.integration, repository: "other/repo" } },
    { ...base, integration: { ...base.integration, evaluationId: "" } },
    { ...base, policyRevision: undefined },
  ]) assert.equal(planPostMerge(input).waiting[0]?.reason, "waiting-recorder");
});

test("[AB-1] post-merge planner allows a separately tested subject only with a pinned same tree", () => {
  const work = [{ ...fixtureWork, claims: [claim] }];
  const integration = { ...base.integration, testedCommit: parent, subjectRelation: "same-tree",
    testedTree: "d".repeat(40), integrationTree: "d".repeat(40) };
  assert.equal(planPostMerge({ ...base, work, integration }).dispatches[0]?.subject, commit);
  assert.equal(planPostMerge({ ...base, work, integration: { ...integration, integrationTree: "e".repeat(40) } }).waiting[0]?.reason, "waiting-recorder");
});

test("[AB-18] post-merge planner names missing history and non-first-parent commits", () => {
  assert.match(planPostMerge({ ...base, firstParent: "", history: "parent-missing" }).waiting[0]?.detail ?? "", /parent is unavailable/i);
  assert.match(planPostMerge({ ...base, history: "not-first-parent", integration: undefined }).waiting[0]?.detail ?? "", /first-parent history/i);
});

test("[AB-2] post-merge planner dispatches exact integration once with a stable key", () => {
  const input = { ...base, work: [{ ...fixtureWork, claims: [claim] }] };
  const first = planPostMerge(input);
  assert.equal(first.dispatches.length, 1);
  assert.equal(first.dispatches[0]?.assignment.station, "integrate");
  assert.equal(first.dispatches[0]?.assignment.step, "verifier");
  assert.equal(first.dispatches[0]?.assignment.card, "verifier");
  assert.equal(first.dispatches[0]?.assignment.allowed_paths.length, 0);
  assert.equal(first.dispatches[0]?.subject, commit);
  const dispatch = first.dispatches[0];
  assert.ok(dispatch);
  assert.deepEqual(planPostMerge({ ...input, receipts: [dispatch.key] }).dispatches, []);
  assert.notEqual(planPostMerge({ ...input, policyRevision: "sha256:" + "d".repeat(64) }).dispatches[0]?.key, first.dispatches[0]?.key);
  const fact = { id: "E1", claimId: "C1", source: "event:E1" };
  const once = planPostMerge({ ...input, evidence: [fact] }).dispatches[0]?.key;
  assert.equal(planPostMerge({ ...input, evidence: [fact, { ...fact }] }).dispatches[0]?.key, once);
});

test("[AB-3] post-merge planner applies promise paths and reports unknown impact", () => {
  const work = [{ ...fixtureWork, promises: [promise] }];
  assert.equal(planPostMerge({ ...base, work }).dispatches[0]?.reason, "promise");
  assert.equal(planPostMerge({ ...base, work, changes: { paths: ["src/b.ts"] } }).dispatches.length, 0);
  const unknown = planPostMerge({ ...base, work, changes: {} });
  assert.equal(unknown.waiting[0]?.reason, "unknown-impact");
  assert.equal(unknown.dispatches.length, 0);
  const merged = planPostMerge({ ...base, work, changes: { paths: ["src/b.ts"] },
    evidence: [{ id: "F1", promiseId: "P1", merged: true, source: "event:F1" }] });
  assert.equal(merged.dispatches.length, 1);
});

test("[AB-4] post-merge planner waits for a future window and reports host unavailability", () => {
  const work = [{ ...fixtureWork, claims: [{ ...claim, window: { end: "2026-12-25T12:00:00Z" } }] }];
  assert.deepEqual(planPostMerge({ ...base, work }).waiting.map(({ reason }) => reason), ["waiting-window"]);
  assert.equal(planPostMerge({ ...base, work, evidence: [{ id: "E1", claimId: "C1", sufficient: true }] }).dispatches.length, 1);
  assert.equal(planPostMerge({ ...base, work: [{ ...fixtureWork, claims: [claim] }], hostAvailable: false }).waiting[0]?.reason, "waiting-host");
});

test("[AB-5] post-merge planner abstains for the same or unknown builder", () => {
  for (const [builder, verifier] of [["same", "same"], [undefined, "verifier-a"], ["builder-a", undefined]]) {
    const result = planPostMerge({ ...base, work: [{ ...fixtureWork, claims: [claim], builder, verifier }] });
    assert.equal(result.dispatches.length, 0);
    assert.equal(result.abstained.length, 1);
  }
});

test("[AB-10] careful pull-request work keeps its signed work and linked packet distinct", () => {
  const input = { ...base, integration: { ...base.integration, work: ["pr-7"] },
    work: [{ ...fixtureWork, id: "pr-7", packet: "CP-9001", claims: [claim] }] };
  const dispatch = planPostMerge(input).dispatches[0];
  assert.equal(dispatch?.work, "pr-7");
  assert.equal(dispatch?.packet, "CP-9001");
});

test("[AB-12] verifier-like report metadata is not a recorder-consumable promise event", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "tenet-post-merge-report-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q", "-b", "main");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "base");
    const directory = path.join(root, "tenet", "packets", "CP-9001-example", "evidence", "post-merge");
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "report.json"), JSON.stringify({ type: "evidence.recorded", work: "CP-9001",
      by: "verifier", data: { kind: "x-promise-observation", "x-verifier": true, promiseId: "P1" } }));
    git("add", ".");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "report");
    const commit = git("rev-parse", "HEAD");
    assert.deepEqual(await mergedPromiseObservations({ cwd: root, commit, records: "tenet" }), { admitted: [], refused: [] });
  } finally { await rm(root, { recursive: true, force: true }); }
});
