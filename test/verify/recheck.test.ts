import assert from "node:assert/strict";
import test from "node:test";
import { needsRecheck } from "../../dist/verify/recheck.js";
import type { DecisionAnswerEvent } from "../../dist/verify/decisions.js";
import type { Decision } from "../../dist/types/generated.js";

const base = { repository: "fixture/project", source_id: "1", actor_login: "Ana", created_at: "2026-12-24T10:00:00Z",
  content_digest: "sha256:" + "a".repeat(64) };
const comment = (edited = false) => ({ ...base, kind: "issue_comment", body: "/tenet approve", edited }) as DecisionAnswerEvent;
const review = (state: string) => ({ ...base, kind: "pull_request_review", state, reviewed_commit: "b".repeat(40) }) as DecisionAnswerEvent;
const decided = (kind: string, name: string) => ({ kind, name }) as Decision;
const people = { owners: [{ id: "ana", forge_accounts: ["ana"] }, { id: "robot", forge_accounts: ["robot"] }],
  bots: [{ id: "robot", forge_accounts: ["robot"] }] };
const asks = { level: "verify" as const, approvals: {}, ...people };
const open = {};

test("a definition approval and a health waiver restart the check in every project, as before", () => {
  for (const decision of [decided("approve", "approve-definition"), decided("waive", "accept-health-regression")]) {
    assert.equal(needsRecheck(comment(), decision, undefined, open), true);
  }
});

test("a campaign or policy approval restarts an open pull request's check, never a merged one's", () => {
  for (const name of ["campaign-approval", "change-policy"]) {
    assert.equal(needsRecheck(comment(), decided("approve", name), { level: "verify" }, open), true, name);
    assert.equal(needsRecheck(comment(), decided("approve", name), { level: "verify" }, { mergedAt: base.created_at }), false, name);
  }
});

test("with approvals asked for, a review, a definition answer or an edited reply restarts the check", () => {
  for (const state of ["approved", "changes_requested", "dismissed"]) {
    assert.equal(needsRecheck(review(state), null, asks, open), true, state);
  }
  assert.equal(needsRecheck(comment(true), null, asks, open), true);
  assert.equal(needsRecheck(comment(), decided("revise", "approve-definition"), asks, open), true);
  assert.equal(needsRecheck(review("commented"), null, asks, open), false);
  assert.equal(needsRecheck(comment(), null, asks, open), false);
  assert.equal(needsRecheck(review("approved"), null, asks, { mergedAt: base.created_at }), false);
});

test("an outsider's or a bot's review or edited reply starts nothing", () => {
  for (const actor_login of ["mallory", "robot"]) {
    for (const event of [review("approved"), review("dismissed"), comment(true)]) {
      assert.equal(needsRecheck({ ...event, actor_login }, null, asks, open), false, actor_login);
    }
  }
});

test("without approvals asked for, nothing new restarts the check", () => {
  for (const policy of [{ level: "verify" as const, ...people }, { level: "observe" as const, approvals: {}, ...people }, undefined]) {
    assert.equal(needsRecheck(review("approved"), null, policy, open), false);
    assert.equal(needsRecheck(comment(true), null, policy, open), false);
  }
});
