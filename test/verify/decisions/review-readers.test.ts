import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { writeRefFiles } from "../../../dist/core/git.js";
import { sha256 } from "../../../dist/core/hash.js";
import { rules, storedPolicyDecision } from "../../../dist/commands/rules.js";
import { level } from "../../../dist/commands/level.js";
import { makeRequest } from "../../../dist/verify/decisions.js";
import { recordedHealthDecisions } from "../../../dist/verify/health-record.js";
import { reconstructWork } from "../../../dist/views/reconstruction.js";
import { definitionAnswer, sharedApprovalRef } from "../../../dist/work/approvals.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const repository = "fixture/checkout";
const head = "c".repeat(40);
const time = "2026-11-23T12:00:00Z";
const source = "42";
const key = "a".repeat(64);
const revokedKey = "b".repeat(64);
const otherKey = "d".repeat(64);

function observation(id: string, state: string, digest: string, decision?: object, edited = false) {
  return { kind: "decision-observation", schema_version: 1, data: { repository, pr: 1, source_kind: "pull_request_review",
    observation: { forge_source_id: id, state, created_at: time, content_digest: "sha256:" + digest.repeat(64),
      ...(edited ? { observed_at: "2026-11-23T12:05:00Z", revoked: true } : {}), forge_actor: "ved" },
    ...(decision ? { decision, candidate: decision } : {}) } };
}

test("[CP-0032] health decisions drop a revoked review and keep another review and a comment", () => {
  const decision = { kind: "approve", name: "change-policy", target: "health", actor: "owner",
    subject: { kind: "git-tree", digest: "sha256:" + "e".repeat(64) },
    proof: { strength: "forge-verified", via: "review", policy_revision: "sha256:" + "f".repeat(64) } };
  const files = { [`observations/pr-1/${key}.json`]: JSON.stringify(observation(source, "approved", "1", decision)),
    [`observations/pr-1/${revokedKey}.json`]: JSON.stringify(observation(source, "dismissed", "2")),
    [`observations/pr-1/${otherKey}.json`]: JSON.stringify({ ...observation("43", "approved", "3", decision), data: {
      ...observation("43", "approved", "3", decision).data, source_kind: "issue_comment" } }) };
  assert.deepEqual(recordedHealthDecisions(files, repository, 1).map((item) => item.record_key), [otherKey]);
});

test("[CP-0032] local definition approval and reconstruction drop a filed review after withdrawal", async () => {
  const repo = await tmpRepo("revoked-readers");
  try {
    const definition = "definition\n";
    const criteria = "{}\n";
    const definitionDigest = "sha256:" + sha256(Buffer.from(definition));
    const criteriaDigest = "sha256:" + sha256(Buffer.from(criteria));
    const folder = "tenet/packets/CP-0001-test";
    await repo.write(`${folder}/definition.md`, definition);
    await repo.write(`${folder}/criteria.json`, criteria);
    repo.git(["add", "."]);
    repo.git(["commit", "-qm", "fixture"]);
    repo.git(["remote", "add", "origin", "https://github.com/fixture/checkout.git"]);
    const request = makeRequest({ repository, work: "pr-1", target: "CP-0001", subject: { kind: "definition", digest: definitionDigest },
      decision_kind: "approve", decision_name: "approve-definition", definition_digest: definitionDigest, criteria_digest: criteriaDigest,
      question: "Approve?", choices: [], evaluation_id: "eval", policy_revision: "sha256:" + "e".repeat(64), allowed_actors: ["owner"] });
    const decision = { kind: "approve", name: "approve-definition", actor: "owner", target: "CP-0001", subject: { kind: "definition", digest: definitionDigest },
      "x-criteria-digest": criteriaDigest, request_id: request.request_id, evaluation_id: "eval",
      proof: { strength: "forge-verified", via: "review", policy_revision: "sha256:" + "e".repeat(64) } };
    const presentation = { repository, work: "pr-1", request_id: request.request_id, evaluation_id: "eval", commit: head, presented_at: "2026-11-23T11:00:00Z" };
    const reconstructionRequest = { request_id: "sha256:" + "3".repeat(64), repository, work: "pr-1", target: "findings",
      subject: { kind: "change", digest: head }, evaluation_id: "eval", decision_kind: "approve", allowed_actors: ["owner"] };
    const reconstructionDecision = { kind: "approve", actor: "owner", target: "findings", subject: reconstructionRequest.subject,
      request_id: reconstructionRequest.request_id, evaluation_id: "eval" };
    const initial = {
      [`decisions/requests/${request.request_id}.json`]: JSON.stringify(request),
      [`decisions/presentations/${key}.json`]: JSON.stringify(presentation),
      [`decisions/${key}.json`]: JSON.stringify(decision),
      [`observations/pr-1/${key}.json`]: JSON.stringify(observation(source, "approved", "1", decision)),
      [`decisions/requests/${reconstructionRequest.request_id}.json`]: JSON.stringify(reconstructionRequest),
      [`decisions/presentations/${"3".repeat(64)}.json`]: JSON.stringify({ ...presentation, request_id: reconstructionRequest.request_id }),
      [`observations/pr-1/${"3".repeat(64)}.json`]: JSON.stringify(observation(source, "approved", "3", reconstructionDecision)),
      "proof/pr-1/latest": JSON.stringify({ id: "run", attempt: 1, startedAt: time, evaluation_id: "eval" }),
      "proof/pr-1/eval/run-1.json": JSON.stringify({ evaluation_id: "eval", tested: { kind: "head", head, commit: head },
        tests: { total: 1, passed: 1, failed: 0, skipped: 0, report: "junit" } }),
    };
    await writeRefFiles("refs/tenet/records", initial, "fixture", { cwd: repo.path });
    const identity = { cwd: repo.path, directory: path.join(repo.path, folder), packet: { id: "CP-0001" } };
    assert.equal((await definitionAnswer(identity as never, [])).verdict, "approve");
    assert.equal((await sharedApprovalRef(identity as never))?.decision_key, key);
    assert.equal((await reconstructWork(repo.path, "pr-1")).authorization.state, "authorized");
    await writeRefFiles("refs/tenet/records", { [`observations/pr-1/${revokedKey}.json`]:
      JSON.stringify(observation(source, "approved", "2", undefined, true)) }, "withdraw", { cwd: repo.path });
    assert.equal((await definitionAnswer(identity as never, [])).verdict, null);
    assert.equal(await sharedApprovalRef(identity as never), null);
    assert.equal((await reconstructWork(repo.path, "pr-1")).authorization.state, "unknown");
  } finally { await repo.cleanup(); }
});

test("[CP-0032] stored policy decisions follow review withdrawal and require provenance when unknown", async () => {
  const repo = await tmpRepo("policy-review");
  try {
    await repo.write("tenet.yaml", "standard: 0.1.1\nlevel: observe\n");
    repo.git(["add", "."]);
    repo.git(["commit", "-qm", "fixture"]);
    const decision = { id: key, kind: "approve", name: "change-policy", target: "acceptance-passed",
      proof: { strength: "forge-verified", via: "review" }, recorded_at: time };
    const files = { [`decisions/${key}.json`]: JSON.stringify(decision),
      [`observations/pr-1/${key}.json`]: JSON.stringify(observation(source, "approved", "1", decision)) };
    await writeRefFiles("refs/tenet/records", files, "approved", { cwd: repo.path });
    assert.equal((await storedPolicyDecision(repo.path, "acceptance-passed"))?.id, key);
    await writeRefFiles("refs/tenet/records", { [`observations/pr-1/${revokedKey}.json`]:
      JSON.stringify(observation(source, "dismissed", "2")) }, "withdrawn", { cwd: repo.path });
    assert.equal(await storedPolicyDecision(repo.path, "acceptance-passed"), undefined);
    await assert.rejects(rules("acceptance-passed", "enforce", { cwd: repo.path }), { code: "TN-POLICY-RULE-DECISION" });
    await assert.rejects(level("protect", { cwd: repo.path }), { code: "TN-POLICY-RULE-DECISION" });
    const fresh = "e".repeat(64);
    await writeRefFiles("refs/tenet/records", { [`decisions/${fresh}.json`]: JSON.stringify({ ...decision, id: fresh }),
      [`observations/pr-1/${fresh}.json`]: JSON.stringify(observation("43", "approved", "3", { ...decision, id: fresh })) },
      "new review", { cwd: repo.path });
    assert.equal((await storedPolicyDecision(repo.path, "acceptance-passed"))?.id, fresh);
    const unknown = "f".repeat(64);
    await writeRefFiles("refs/tenet/records", { [`decisions/${unknown}.json`]: JSON.stringify({ ...decision, id: unknown, target: "budget" }) },
      "no observation", { cwd: repo.path });
    await assert.rejects(storedPolicyDecision(repo.path, "budget"), (error: unknown) => {
      const finding = (error as { finding?: { code?: string; message?: string } }).finding;
      return finding?.code === "TN-POLICY-SCHEMA" && /observation|state|review/i.test(finding.message ?? "");
    });
    const noState = "4".repeat(64);
    const stateLess = observation("44", "approved", "4");
    await writeRefFiles("refs/tenet/records", {
      [`decisions/${noState}.json`]: JSON.stringify({ ...decision, id: noState, target: "health-ratchet" }),
      [`observations/pr-1/${noState}.json`]: JSON.stringify({ ...stateLess, data: { ...stateLess.data,
        observation: { ...stateLess.data.observation, state: undefined } } }),
    }, "missing state", { cwd: repo.path });
    await assert.rejects(storedPolicyDecision(repo.path, "health-ratchet"), (error: unknown) =>
      (error as { finding?: { code?: string } }).finding?.code === "TN-POLICY-SCHEMA");
    await writeRefFiles("refs/tenet/records", { "decisions/legacy.json": JSON.stringify({
      id: "legacy", kind: "approve", name: "change-policy", target: "legacy", proof: { strength: "forge-verified" },
    }) }, "legacy", { cwd: repo.path });
    assert.equal((await storedPolicyDecision(repo.path, "legacy"))?.id, "legacy");
  } finally { await repo.cleanup(); }
});
