import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { makeRequest, recordAnswer } from "../../../dist/verify/decisions.js";
import { persistDecisionAnswer, retainDecisionPresentation, retainDecisionRequest } from "../../../dist/verify/records.js";
import { verifyVisualEvidence } from "../../../dist/verify/visual-evidence.js";

const request = makeRequest({
  repository: "fixture/project", work: "pr-1", target: "AB-1",
  subject: { kind: "git-tree", digest: "sha256:" + "a".repeat(64) },
  decision_kind: "approve", question: "Approve?", choices: [], evaluation_id: "eval",
  policy_revision: "sha256:" + "b".repeat(64), allowed_actors: ["owner"], expires_at: "2026-11-24T00:00:00Z",
});
const presentation = {
  repository: request.repository, work: request.work, request_id: request.request_id,
  evaluation_id: "eval", commit: "c".repeat(40), visible_source_id: "1", presented_at: "2026-11-23T11:00:00Z",
  proof: { owners: [{ id: "owner", forge_accounts: ["reviewer"] }], level: "protect" as const, pr_author: "builder", minimum_strength: "forge-verified" as const },
};
const snapshot = { current_evaluation_id: "eval", current_tested_commit: presentation.commit, presentation, eligible_count: 1 };
const review = {
  kind: "pull_request_review" as const, repository: request.repository, source_id: "42", actor_login: "reviewer",
  reviewed_commit: presentation.commit, created_at: "2026-11-23T12:00:00Z", state: "approved",
  content_digest: "sha256:" + "d".repeat(64),
};

test("[CP-0032] edited and withdrawn reviews invalidate the review without deleting observations", () => {
  assert.equal(recordAnswer(request, review, snapshot).decision?.kind, "approve");
  for (const change of [{ edited: true }, { state: "dismissed" }, { state: "withdrawn" }]) {
    const result = recordAnswer(request, { ...review, ...change }, snapshot);
    assert.equal(result.decision, null);
    assert.equal(result.observation.forge_source_id, "42");
    assert.equal(result.observation.revoked, true);
  }
});

test("[CP-0032] persisted review revocation suppresses the earlier approval and its redelivery", async () => {
  const files: Record<string, string> = {};
  let tip = 0;
  const store = {
    async read() { return { tip: String(tip), files: { ...files } }; },
    async readDecisions() { return { tip: String(tip), files: { ...files } }; },
    async write(snapshot: { tip: string | null }, change: Record<string, string>) {
      if (snapshot.tip !== String(tip)) return false;
      Object.assign(files, change);
      tip += 1;
      return true;
    },
  };
  const noWait = async () => {};
  assert.equal(await retainDecisionRequest(store, request, noWait), true);
  assert.equal(await retainDecisionPresentation(store, request, presentation, noWait), true);
  const current = { evaluation_id: "eval", commit: presentation.commit };
  const send = (event: typeof review & { edited?: boolean; observed_at?: string }) =>
    persistDecisionAnswer({ pr: 1, event, store, current, wait: noWait });
  const approved = await send(review);
  assert.equal(approved.result.decision?.kind, "approve");
  const withdrawn = await send({ ...review, state: "dismissed", edited: true, observed_at: "2026-11-23T12:05:00Z",
    content_digest: "sha256:" + "e".repeat(64) });
  assert.equal(withdrawn.result.decision, null);
  assert.equal(withdrawn.result.observation.revoked, true);
  assert.notEqual(withdrawn.filename, approved.filename);
  assert.equal((await send(review)).result.decision, null);
  assert.equal(JSON.parse(files[approved.filename] ?? "").data.decision.kind, "approve");
  const other = await send({ ...review, source_id: "43", created_at: "2026-11-23T12:10:00Z",
    content_digest: "sha256:" + "f".repeat(64) });
  assert.equal(other.result.decision?.kind, "approve");
  assert.equal((await send({ ...review, source_id: "43", state: "approved", created_at: "2026-11-23T12:10:00Z",
    content_digest: "sha256:" + "f".repeat(64) })).result.decision?.kind, "approve");
});

test("[CP-0032] visual attestations verify exact bytes and distinguish missing or mismatched files", async () => {
  await mkdir(path.join(process.cwd(), ".test-tmp"), { recursive: true });
  const directory = await mkdtemp(path.join(process.cwd(), ".test-tmp", "visual-"));
  try {
    const bytes = Buffer.from([0, 255, 13, 10, 128, 1]);
    await writeFile(path.join(directory, "capture.png"), bytes);
    const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
    const artifact = { kind: "screenshot", path: "capture.png", digest };
    const evidence = { kind: "attestation", method: "visual-runtime", payload: { artifacts: [artifact] } };
    assert.deepEqual(await verifyVisualEvidence(evidence, directory), [artifact]);
    await writeFile(path.join(directory, "capture.png"), Buffer.from([0, 255, 10, 128, 1]));
    await assert.rejects(verifyVisualEvidence(evidence, directory), (error: unknown) =>
      (error as { code?: string }).code === "TN-EVIDENCE-HASH");
    await rm(path.join(directory, "capture.png"));
    await assert.rejects(verifyVisualEvidence(evidence, directory), (error: unknown) =>
      (error as { code?: string }).code === "TN-EVIDENCE-HASH");
    for (const kind of ["recording", "trace"]) {
      await writeFile(path.join(directory, "capture.png"), bytes);
      assert.deepEqual(await verifyVisualEvidence({ ...evidence, payload: { artifacts: [{ ...artifact, kind }] } }, directory),
        [{ ...artifact, kind }]);
    }
    await assert.rejects(verifyVisualEvidence({ ...evidence, payload: { artifacts: [{ ...artifact, path: "../escape" }] } }, directory),
      (error: unknown) => (error as { code?: string }).code === "TN-PATH-ESCAPE");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("[CP-0032] visual evidence caps file bytes and artifact count", async () => {
  await mkdir(path.join(process.cwd(), ".test-tmp"), { recursive: true });
  const directory = await mkdtemp(path.join(process.cwd(), ".test-tmp", "visual-limit-"));
  try {
    const filename = path.join(directory, "large.bin");
    await writeFile(filename, "");
    await truncate(filename, 50 * 1024 * 1024 + 1);
    const artifact = { kind: "screenshot", path: "large.bin", digest: "sha256:" + "0".repeat(64) };
    const evidence = { kind: "attestation", method: "visual-runtime", payload: { artifacts: [artifact] } };
    await assert.rejects(verifyVisualEvidence(evidence, directory), (error: unknown) =>
      (error as { code?: string; message?: string }).code === "TN-EVIDENCE-HASH" &&
      /limit|exceeds/i.test((error as { message: string }).message));
    await assert.rejects(verifyVisualEvidence({ ...evidence, payload: { artifacts: Array.from({ length: 201 }, () => artifact) } }, directory),
      (error: unknown) => (error as { code?: string; message?: string }).code === "TN-EVIDENCE-HASH" &&
        /limit|200/i.test((error as { message: string }).message));
  } finally { await rm(directory, { recursive: true, force: true }); }
});
