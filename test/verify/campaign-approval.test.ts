import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const api = import(pathToFileURL(path.resolve("dist", "verify", "campaign-approval.js")).href);

async function covered() {
  const { campaignDigest } = await api;
  const targets = ["svc-a", "svc-b"];
  const scope = ["services/**"];
  const digest = campaignDigest(targets, scope);
  return {
    campaign: { id: "CP-0100", targets, scope, digest },
    decision: {
      id: "d1", kind: "approve", name: "campaign-approval", campaign: "CP-0100", campaign_digest: digest,
      actor: "Ana", strength: "forge-verified", policy_revision: "p1", expiry: "2027-01-01T00:00:00Z",
    },
    child: { work: "CP-0101", parent_campaign: "CP-0100", target: "svc-a", paths: ["services/a/x.ts"],
      author: "bot", committers: ["bot"], protected: false },
    policy_revision: "p1",
    at: "2026-12-23T00:00:00Z",
  };
}

test("one decision covers a child inside the declared scope", async () => {
  const { inheritedApproval } = await api;
  assert.deepEqual(inheritedApproval(await covered()), { inherited: true, decision: "d1", approved_by: "Ana" });
});

test("anything else falls back to the child's own approval", async () => {
  const { inheritedApproval, campaignDigest } = await api;
  const base = await covered();
  const { campaign, decision, child } = base;
  const cases: [string, object][] = [
    ["no-decision", { decision: undefined }],
    ["not-campaign-approval", { decision: { ...decision, kind: "waive" } }],
    ["not-campaign-approval", { decision: { ...decision, name: "release" } }],
    ["weak-proof", { decision: { ...decision, strength: "detected" } }],
    ["another-campaign", { decision: { ...decision, campaign: "CP-0999" } }],
    ["not-a-child", { child: { ...child, parent_campaign: undefined } }],
    // The targets or the scope changed under the recorded digest.
    ["campaign-changed", { campaign: { ...campaign, targets: ["svc-a", "svc-z"] } }],
    ["campaign-changed", { campaign: { ...campaign, scope: ["**"] } }],
    // Both changed and re-digested: not what was approved.
    ["campaign-changed", { campaign: { ...campaign, scope: ["**"], digest: campaignDigest(campaign.targets, ["**"]) } }],
    ["target-outside", { child: { ...child, target: "svc-z" } }],
    ["outside-scope", { child: { ...child, paths: ["services/a/x.ts", "tenet.yaml"] } }],
    ["outside-scope", { child: { ...child, paths: [] } }],
    ["outside-scope", { child: { ...child, paths: ["services/../tenet.yaml"] } }],
    ["protected-change", { child: { ...child, protected: true } }],
    ["self-approval", { child: { ...child, author: "ana" } }],
    ["self-approval", { child: { ...child, committers: ["bot", "ANA"] } }],
    ["authorship-unknown", { child: { ...child, author: "" } }],
    ["authorship-unknown", { child: { ...child, committers: undefined } }],
    ["authorship-unknown", { child: { ...child, committers: [] } }],
    ["authorship-unknown", { child: { ...child, committers: ["bot", ""] } }],
    ["expired", { at: "2027-01-01T00:00:00Z" }],
    ["expired", { decision: { ...decision, expiry: "soon" } }],
    ["withdrawn", { decision: { ...decision, withdrawn: true } }],
    ["policy-changed", { policy_revision: "p2" }],
  ];
  for (const [reason, change] of cases) {
    assert.deepEqual(inheritedApproval({ ...base, ...change }), { inherited: false, reason }, reason);
  }
});

test("an empty scope covers nothing, and order does not change the digest", async () => {
  const { inheritedApproval, campaignDigest } = await api;
  const base = await covered();
  const digest = campaignDigest(base.campaign.targets, []);
  assert.deepEqual(inheritedApproval({ ...base, campaign: { ...base.campaign, scope: [], digest },
    decision: { ...base.decision, campaign_digest: digest } }), { inherited: false, reason: "outside-scope" });
  assert.equal(campaignDigest(["b", "a"], ["y", "x"]), campaignDigest(["a", "b"], ["x", "y"]));
});
