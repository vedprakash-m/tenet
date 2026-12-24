import assert from "node:assert/strict";
import { test } from "node:test";
import { buildVerify } from "../build.ts";

buildVerify();
const { makeRequest, recordAnswer } = await import("../../../dist/verify/decisions.js");
const { readHealthMergeWaivers } = await import("../../../dist/verify/health-merge-record.js");
const { validate } = await import("../../../dist/core/schema.js");

const evaluation = `sha256:${"e".repeat(64)}`;
const request = makeRequest({
  repository: "fixture/project", work: "pr-4", target: "tenet/intent.md#retry",
  subject: { kind: "commit", digest: `sha1:${"a".repeat(40)}` }, decision_kind: "approve",
  question: "Bless?", choices: [], evaluation_id: evaluation, policy_revision: `sha1:${"b".repeat(40)}`,
  allowed_actors: ["owner"], expires_at: "2030-01-01T00:00:00Z",
});
const bless = (level: "verify" | "assure", suffix: string) => recordAnswer(request, {
  kind: "issue_comment", repository: "fixture/project", source_id: "1", content_digest: `sha256:${"c".repeat(64)}`,
  created_at: "2029-01-01T00:00:00Z", actor_login: "person", body: `/tenet bless tenet/intent.md#retry${suffix}`,
}, {
  current_evaluation_id: evaluation, current_tested_commit: "a".repeat(40), eligible_count: 1,
  presentation: {
    request_id: request.request_id, repository: "fixture/project", work: "pr-4", evaluation_id: evaluation,
    commit: "a".repeat(40), presented_at: "2028-01-01T00:00:00Z", visible_source_id: "card",
    proof: { owners: [{ id: "owner", forge_accounts: ["person"] }], level, pr_author: "bot", minimum_strength: "forge-verified",
      blessing: { doc: "tenet/intent.md", section: "retry", blessed_digest: "sha256:x", commit_author: "bot" } },
  },
});

test("at assure a bless reply must name the evaluation", () => {
  assert.equal(bless("assure", "").decision, null);
  assert.equal(bless("assure", "").findings[0]?.code, "TN-DEC-AMBIGUOUS");
  assert.equal(bless("assure", ` @${evaluation}`).decision?.kind, "approve");
  assert.equal(bless("verify", "").decision?.kind, "approve");
});

test("at assure a waiver that only claims person-present does not apply", async () => {
  const revision = (letter: string) => `sha1:${letter.repeat(40)}`;
  const decision = {
    id: "waiver-1", kind: "waive", name: "accept-health-regression", actor: "owner", target: "lint",
    subject: { kind: "commit", digest: revision("a"), base: revision("b") }, scope: { area: "app", indicator: "lint" },
    reason: "accepted", expiry: "2030-01-01T00:00:00Z",
    proof: { strength: "person-present", via: "reply", policy_revision: revision("b") },
  };
  const entry = { kind: "decision-observation", data: { repository: "fixture/project", pr: 4, decision,
    observation: { forge_actor: "person" } } };
  const read = (level: string) => readHealthMergeWaivers({
    records: { readDecisions: async () => ({ tip: null, files: { [`observations/pr-4/${"0".repeat(64)}.json`]: JSON.stringify(entry) } }) } as never,
    policy: { level, owners: [{ id: "owner", forge_accounts: ["person"] }],
      health: { indicators: { lint: { owners: ["owner"] } } } } as never,
    repository: "fixture/project", target: "b".repeat(40), at: new Date("2029-01-01T00:00:00Z"),
    candidate: { tested_commit: "a".repeat(40), member_work: ["pr-4"] } as never,
  });
  assert.deepEqual(await read("assure"), {});
  assert.deepEqual(await read("verify"), { "waiver-1": "2030-01-01T00:00:00Z" });
});

test("holdout.mode can be declared as external or in-repo, and nothing else", () => {
  const errors = (holdout: unknown) => JSON.stringify(validate("tenet-yaml", { holdout })).includes("holdout");
  assert.equal(errors({ mode: "external" }), false);
  assert.equal(errors({ mode: "in-repo" }), false);
  assert.equal(errors({ mode: "hidden" }), true);
  assert.equal(errors({}), true);
  assert.equal(errors({ mode: "external", path: "x" }), true);
});
