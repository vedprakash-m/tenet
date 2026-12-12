import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { Policy } from "../../src/policy/index.ts";
import type { ReceiptKey, SignedReceipt } from "../../src/core/sign.ts";
import type { ProofCard } from "../../src/types/generated.ts";
import type { DecisionAnswerEvent, DecisionPresentation } from "../../src/verify/decisions.ts";
import type { ForgeAdapter } from "../../src/verify/forge.ts";
import type { RecordsStore } from "../../src/verify/records.ts";
import { buildVerify } from "./build.ts";

buildVerify();
const { jcs, sha256 } = await import("../../dist/core/hash.js");
const { signReceipt, verifyReceipt } = await import("../../dist/core/sign.js");
const { evidenceFilePath, keepEvidence } = await import("../../dist/verify/evidence.js");
const { makeRequest, recordAnswer, renderRequest } = await import("../../dist/verify/decisions.js");
const { keepCiOverride, planCiOverride } = await import("../../dist/verify/overrides.js");

const repository = "example/sandbox";
const pr = { number: 7, body: "", head: "a".repeat(40), base: "b".repeat(40), author: "fixture-author" };
const now = new Date("2026-12-12T00:00:00Z");
const latest = { id: "42", attempt: 1, startedAt: now.toISOString(), evaluation_id: "0a".repeat(8) };
const tested = { commit: "c".repeat(40), head: pr.head, base: pr.base, kind: "merge-candidate" as const };
const card = {
  tested, evaluation_id: latest.evaluation_id, degraded: ["not checked: check timed out"],
} as ProofCard;
const policy = {
  level: "verify", owners: [
    { id: "eligible", forge_accounts: ["fixture-owner"] },
    { id: "author", forge_accounts: [pr.author] },
  ],
} as Policy;
const forge = { postDecisionRequest: async () => ({ visible_source_id: "1", presented_at: now.toISOString() }) } as ForgeAdapter;
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest();
const key: ReceiptKey = {
  key_id: "test-adapter",
  sign: hash,
  verify: (payload, signature) => hash(payload).equals(signature),
};

function memory() {
  const files: Record<string, string> = {};
  const store: RecordsStore = {
    read: async (paths) => ({ tip: null, files: Object.fromEntries(paths.flatMap((path) => files[path] === undefined ? [] : [[path, files[path]]])) }),
    write: async (_snapshot, changes) => { Object.assign(files, changes); return true; },
    readDecisions: async () => ({ tip: null, files: {} }),
  };
  return { files, store };
}

async function fixture() {
  const { store } = memory();
  const plan = await planCiOverride({ card, repository, pr, policy, now, forge, records: store, run: latest });
  assert.ok(plan?.request && plan.proof);
  const request = makeRequest(plan.request);
  const presentation: DecisionPresentation = {
    request_id: request.request_id, repository, work: "pr-7", evaluation_id: latest.evaluation_id,
    commit: pr.head, presented_at: now.toISOString(), visible_source_id: "9", proof: plan.proof,
  };
  const snapshot = {
    current_evaluation_id: latest.evaluation_id, current_tested_commit: pr.head, current_policy_revision: pr.base,
    presentation, eligible_count: 1,
  };
  const event: DecisionAnswerEvent = {
    kind: "issue_comment", repository, source_id: "11", content_digest: `sha256:${"d".repeat(64)}`,
    actor_login: "fixture-owner", body: `/tenet override ci-results @${latest.evaluation_id} Runner timed out`,
    created_at: "2026-12-12T00:10:00Z",
  };
  return { event, snapshot, request };
}

test("an override keeps a signed companion for the exact failed evaluation without replacing the original", async () => {
  const { request, event, snapshot } = await fixture();
  assert.match(renderRequest(request), /\/tenet override ci-results @/);
  const { decision } = recordAnswer(request, event, snapshot);
  assert.equal(decision?.kind, "waive");
  assert.equal(decision.name, "override");
  const { store: evidence, files } = memory();
  const subject = { repository, commit: tested.commit, target: tested.base };
  const original = signReceipt({
    subject_digest: `sha256:${sha256(jcs(subject))}`, id: `${latest.evaluation_id}-${latest.id}-${latest.attempt}`,
    repository, work: "pr-7", evaluation_id: latest.evaluation_id, conclusion: "failure", card,
  }, key);
  assert.equal(await keepEvidence(evidence, original), true);
  const initial = files[evidenceFilePath(original.envelope.store_path)];
  const input = { decision, event, pr, latest, evidence, key };
  const path = await keepCiOverride(input);
  assert.ok(path);
  const stored = JSON.parse(files[evidenceFilePath(path)] ?? "") as SignedReceipt;
  assert.equal(verifyReceipt({ ...stored, key }).valid, true);
  assert.equal(stored.receipt.conclusion, "failure");
  assert.equal(stored.receipt.disposition, "accepted-without-verification");
  assert.equal(stored.receipt.verified_credit, false);
  assert.equal(stored.receipt.original_receipt, original.envelope.store_path);
  assert.equal(stored.receipt.tested_revision, tested.commit);
  assert.equal(stored.receipt.policy_revision, pr.base);
  assert.equal(files[evidenceFilePath(original.envelope.store_path)], initial);
  assert.equal(await keepCiOverride(input), path);
  assert.equal(Object.keys(files).length, 2);
  assert.equal(await keepCiOverride({ ...input, pr: { ...pr, head: "e".repeat(40) } }), null);
  assert.equal(await keepCiOverride({ ...input, evidence: memory().store }), null);
});

test("an override refuses expired, unauthorized and mismatched replies", async () => {
  const { request, event, snapshot } = await fixture();
  const cases = [
    { label: "expired", reply: { ...event, created_at: request.expires_at }, snapshot, code: "TN-DEC-EXPIRED" },
    { label: "unauthorized", reply: { ...event, actor_login: "somebody-else" }, snapshot, code: "TN-DEC-ACTOR" },
    { label: "self-waiver", reply: { ...event, actor_login: pr.author }, snapshot, code: "TN-DEC-ACTOR" },
    { label: "moved evaluation", reply: event, snapshot: { ...snapshot, current_evaluation_id: "different" }, code: "TN-DEC-STALE" },
    { label: "moved PR head", reply: event, snapshot: { ...snapshot, current_tested_commit: "f".repeat(40) }, code: "TN-DEC-STALE" },
    { label: "different policy", reply: event, snapshot: { ...snapshot, current_policy_revision: "f".repeat(40) } },
    { label: "other control", reply: { ...event, body: event.body.replace("ci-results", "storage") }, snapshot },
    { label: "generic approval", reply: { ...event, body: `/tenet approve @${latest.evaluation_id}` }, snapshot },
    { label: "edited", reply: { ...event, edited: true }, snapshot },
  ];
  for (const { label, reply, snapshot: current, code } of cases) {
    const result = recordAnswer(request, reply, current);
    assert.equal(result.decision, null, label);
    if (code) assert.equal(result.findings[0]?.code, code, label);
  }
});
