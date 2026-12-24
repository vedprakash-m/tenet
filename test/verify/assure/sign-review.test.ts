import assert from "node:assert/strict";
import test from "node:test";
import { decisionBotAccounts, isSignReply } from "../../../dist/commands/verify.js";
import { personPresentPayload } from "../../../dist/verify/attest.js";
import { makeRequest } from "../../../dist/verify/decisions.js";
import { storedDecisionValid, verifyKeyDecision } from "../../../dist/verify/person-present.js";
import { jcs, sha256 } from "../../../dist/core/hash.js";
import { keyChallengePaths } from "../../../dist/verify/person-present.js";
import { securityKey, sshsig } from "./sshsig.ts";
import { storedPolicyDecision } from "../../../dist/commands/rules.js";
import { writeRefFiles } from "../../../dist/core/git.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const at = "2029-01-01T00:00:00Z";
const key = securityKey();
const request = makeRequest({ repository: "fixture/project", work: "pr-1", target: "tenet.yaml",
  subject: { kind: "commit", digest: `sha1:${"a".repeat(40)}` }, decision_kind: "approve", decision_name: "change-policy",
  question: "Approve?", choices: [{ id: "1", label: "approve" }], evaluation_id: "evaluation-1",
  policy_revision: `sha1:${"b".repeat(40)}`, allowed_actors: ["owner"], expires_at: "2030-01-01T00:00:00Z" });
const policy = { owners: [{ id: "owner", forge_accounts: ["owner-login"], keys: [{ public_key: key.line, added: "2028-01-01" }] }] };
const challenge = "challenge";
const payload = personPresentPayload(request as unknown as Record<string, unknown>, "1", "owner", challenge).toString("utf8");
const signature = sshsig(key, payload);

test("[AB-B3-8] leading whitespace still fetches sign facts and assure refuses missing facts", () => {
  assert.equal(isSignReply(` /tenet sign @evaluation-1\n${signature}`), true);
  assert.deepEqual(verifyKeyDecision({ request, choice_id: "1", actor_id: "owner", challenge, signature, policy,
    repository: "fixture/project", received_at: at, pr_author: "other", level: "assure" }),
    { accepted: false, reason: "unreadable" });
});

test("[AB-B3-9] absent bots in a loaded policy is empty, not unreadable", () => {
  assert.deepEqual(decisionBotAccounts({}), []);
  assert.deepEqual(decisionBotAccounts({ bots: [{ forge_accounts: ["bot"] }] }), ["bot"]);
  assert.equal(decisionBotAccounts(null), null);
});

test("[AB-B3-10] stored verification binds the exact observation and fails closed without separation facts", () => {
  const decision = { kind: "approve", name: "change-policy", actor: "owner", target: request.target, subject: request.subject,
    request_id: request.request_id, evaluation_id: request.evaluation_id, sig: signature,
    proof: { strength: "person-present", "x-person-present": { payload, signature, challenge, received_at: at, choice_id: "1" } } };
  const presentation = { request_id: request.request_id, repository: request.repository, work: request.work,
    evaluation_id: request.evaluation_id, presented_at: "2028-12-01T00:00:00Z", proof: { owners: policy.owners, pr_author: "other" } };
  const base = {
    [`decisions/requests/${request.request_id}.json`]: jcs(request),
    "decisions/presentations/one.json": jcs(presentation),
    [keyChallengePaths(request, "owner").issued]: jcs({ challenge }),
  };
  const wrong = { kind: "decision-observation", data: { request_id: request.request_id, candidate: { ...decision, actor: "other" },
    observation: { created_at: "2028-12-01T00:00:00Z", committers: [], bots: [] } } };
  const right = { kind: "decision-observation", data: { request_id: request.request_id, candidate: decision,
    observation: { created_at: at, committers: [], bots: [] } } };
  assert.equal(storedDecisionValid(Object.entries({ ...base, "observations/pr-1/wrong.json": jcs(wrong) }), decision,
    { repository: request.repository, level: "assure" }), false);
  assert.equal(storedDecisionValid(Object.entries({ ...base, "observations/pr-1/wrong.json": jcs(wrong),
    "observations/pr-1/right.json": jcs(right) }), decision, { repository: request.repository, level: "assure" }), true);
  const missing = { ...right, data: { ...right.data, observation: { created_at: at } } };
  assert.equal(storedDecisionValid(Object.entries({ ...base, "observations/pr-1/right.json": jcs(missing) }), decision,
    { repository: request.repository, level: "assure" }), false);
  assert.equal(storedDecisionValid(Object.entries({ ...base, "observations/pr-1/right.json": jcs(right) }), decision,
    { repository: "other/project", level: "assure" }), false);
});

test("[AB-B3-11] policy readers use the checkout repository, not the stored request repository", async (t) => {
  const repo = await tmpRepo("b3-policy-repository");
  t.after(repo.cleanup);
  repo.git(["commit", "--allow-empty", "-qm", "base"]);
  repo.git(["remote", "add", "origin", "https://github.com/other/project.git"]);
  const tree = repo.git(["mktree"], "").trim();
  const root = repo.git(["commit-tree", tree, "-m", "records"]).trim();
  repo.git(["update-ref", "refs/tenet/records", root]);
  const decision = { kind: "approve", name: "change-policy", actor: "owner", target: request.target, subject: request.subject,
    request_id: request.request_id, evaluation_id: request.evaluation_id, sig: signature,
    proof: { strength: "person-present", policy_revision: request.policy_revision,
      "x-person-present": { payload, signature, challenge, received_at: at, choice_id: "1" } } };
  const presentation = { request_id: request.request_id, repository: request.repository, work: request.work,
    evaluation_id: request.evaluation_id, presented_at: "2028-12-01T00:00:00Z",
    proof: { owners: policy.owners, pr_author: "other", level: "assure" } };
  const observation = { kind: "decision-observation", data: { request_id: request.request_id, candidate: decision,
    observation: { created_at: at, committers: [], bots: [] } } };
  await writeRefFiles("refs/tenet/records", {
    [`decisions/requests/${request.request_id}.json`]: jcs(request),
    "decisions/presentations/one.json": jcs(presentation),
    [keyChallengePaths(request, "owner").issued]: jcs({ challenge }),
    [`decisions/${"1".repeat(64)}.json`]: jcs(decision),
    [`observations/pr-1/${"1".repeat(64)}.json`]: jcs(observation),
  }, "fixture", { cwd: repo.path });
  assert.equal(await storedPolicyDecision(repo.path), undefined);
});
