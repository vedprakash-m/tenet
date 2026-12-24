import assert from "node:assert/strict";
import test from "node:test";
import { loadPolicyModule } from "./loadPolicyModule.ts";

const api = loadPolicyModule();

const covered = {
  campaign: { id: "CP-0100", targets: ["svc-a", "svc-b"], targets_digest: "sha256:t", scope: ["services/**"] },
  decision: {
    id: "d1", kind: "approve", name: "campaign-approval", campaign: "CP-0100", targets_digest: "sha256:t",
    actor: "ana", strength: "forge-verified", policy_revision: "p1", expiry: "2027-01-01T00:00:00Z",
  },
  child: { work: "CP-0101", parent_campaign: "CP-0100", target: "svc-a", paths: ["services/a/x.ts"],
    author: "bot", protected: false },
  policy_revision: "p1",
  at: "2026-12-23T00:00:00Z",
};

test("one decision covers a child inside the declared scope", async () => {
  const { inheritedApproval } = await api;
  assert.deepEqual(inheritedApproval(covered), { inherited: true, decision: "d1", approved_by: "ana" });
});

test("anything else falls back to the child's own approval", async () => {
  const { inheritedApproval } = await api;
  const { campaign, decision, child } = covered;
  const cases: [string, object][] = [
    ["no-decision", { decision: undefined }],
    ["not-campaign-approval", { decision: { ...decision, kind: "waive" } }],
    ["not-campaign-approval", { decision: { ...decision, name: "release" } }],
    ["weak-proof", { decision: { ...decision, strength: "detected" } }],
    ["another-campaign", { decision: { ...decision, campaign: "CP-0999" } }],
    ["not-a-child", { child: { ...child, parent_campaign: undefined } }],
    ["targets-changed", { campaign: { ...campaign, targets_digest: "sha256:u" } }],
    ["target-outside", { child: { ...child, target: "svc-z" } }],
    ["outside-scope", { child: { ...child, paths: ["services/a/x.ts", "tenet.yaml"] } }],
    ["outside-scope", { child: { ...child, paths: [] } }],
    ["outside-scope", { child: { ...child, paths: ["services/../tenet.yaml"] } }],
    ["outside-scope", { campaign: { ...campaign, scope: [] } }],
    ["protected-change", { child: { ...child, protected: true } }],
    ["self-approval", { child: { ...child, author: "ana" } }],
    ["expired", { at: "2027-01-01T00:00:00Z" }],
    ["expired", { decision: { ...decision, expiry: "soon" } }],
    ["withdrawn", { decision: { ...decision, withdrawn: true } }],
    ["policy-changed", { policy_revision: "p2" }],
  ];
  for (const [reason, change] of cases) {
    assert.deepEqual(inheritedApproval({ ...covered, ...change }), { inherited: false, reason }, reason);
  }
});
