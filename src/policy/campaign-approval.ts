import { match } from "./selectors.js";

/**
 * R-141: whether a campaign approval covers one child's approval. It decides who approved, never
 * whether the child is proven: the child is still verified by itself. Every doubt falls back.
 */
export type CampaignDecision = {
  id: string;
  kind: string;
  name: string;
  campaign: string;
  /** The target set the decision was made for. */
  targets_digest: string;
  actor: string;
  strength: string;
  policy_revision: string;
  expiry?: string;
  withdrawn?: boolean;
};

export type InheritanceInput = {
  campaign: { id: string; targets: readonly string[]; targets_digest: string; scope: readonly string[] };
  decision: CampaignDecision | undefined;
  child: {
    work: string;
    parent_campaign: string | undefined;
    target: string;
    /** Every changed path, both names of a rename. Unknown or empty never inherits. */
    paths: readonly string[];
    author: string;
    protected: boolean;
  };
  policy_revision: string;
  at: string;
};

export type FallbackReason =
  | "no-decision" | "not-campaign-approval" | "weak-proof" | "another-campaign" | "not-a-child"
  | "targets-changed" | "target-outside" | "outside-scope" | "protected-change" | "self-approval"
  | "expired" | "withdrawn" | "policy-changed";

export type Inheritance =
  | { inherited: true; decision: string; approved_by: string }
  | { inherited: false; reason: FallbackReason };

function fallback(input: InheritanceInput): FallbackReason | null {
  const { campaign, decision, child } = input;
  if (!decision) return "no-decision";
  if (decision.kind !== "approve" || decision.name !== "campaign-approval") return "not-campaign-approval";
  if (decision.strength !== "forge-verified" && decision.strength !== "person-present") return "weak-proof";
  if (decision.campaign !== campaign.id) return "another-campaign";
  if (child.parent_campaign !== campaign.id) return "not-a-child";
  if (decision.targets_digest !== campaign.targets_digest) return "targets-changed";
  if (!campaign.targets.includes(child.target)) return "target-outside";
  const inScope = (file: string) => !file.replaceAll("\\", "/").split("/").includes("..") &&
    match([...campaign.scope], file);
  if (!campaign.scope.length || !child.paths.length || !child.paths.every(inScope)) return "outside-scope";
  if (child.protected) return "protected-change";
  if (child.author === decision.actor) return "self-approval";
  // An unreadable time on either side compares false, so it counts as expired.
  if (decision.expiry !== undefined && !(Date.parse(decision.expiry) > Date.parse(input.at))) return "expired";
  if (decision.withdrawn) return "withdrawn";
  if (decision.policy_revision !== input.policy_revision) return "policy-changed";
  return null;
}

export function inheritedApproval(input: InheritanceInput): Inheritance {
  const reason = fallback(input);
  const decision = input.decision;
  return reason === null && decision
    ? { inherited: true, decision: decision.id, approved_by: decision.actor }
    : { inherited: false, reason: reason ?? "no-decision" };
}
