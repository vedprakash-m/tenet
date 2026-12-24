import { jcs, sha256 } from "../core/hash.js";
import { match } from "../policy/selectors.js";
import { sameLogin } from "./decisions.js";
import { attributedStrength } from "./person-present.js";

/**
 * R-141: whether a campaign approval covers one child's approval. It decides who approved, never
 * whether the child is proven: the child is still verified by itself. Every doubt falls back.
 */
export type CampaignDecision = {
  id: string;
  kind: string;
  name: string;
  campaign: string;
  /** `campaignDigest` of the targets and scope the decision was made for. */
  campaign_digest: string;
  actor: string;
  actor_accounts?: readonly string[];
  strength: string;
  policy_revision: string;
  expiry?: string;
  withdrawn?: boolean;
};

export type InheritanceInput = {
  campaign: { id: string; targets: readonly string[]; scope: readonly string[]; digest: string; halted?: boolean;
    excluded?: readonly { target: string }[] };
  decision: CampaignDecision | undefined;
  child: {
    work: string;
    parent_campaign: string | undefined;
    target: string;
    /** Every changed path, both names of a rename. Unknown or empty never inherits. */
    paths: readonly string[];
    author: string;
    /** Everyone who committed to the change. Unknown or empty never inherits. */
    committers: readonly string[] | undefined;
    protected: boolean;
  };
  policy_revision: string;
  at: string;
  level?: string;
};

export type FallbackReason =
  | "no-decision" | "not-campaign-approval" | "weak-proof" | "another-campaign" | "not-a-child"
  | "campaign-changed" | "target-outside" | "outside-scope" | "protected-change" | "authorship-unknown"
  | "self-approval"
  | "expired" | "withdrawn" | "policy-changed" | "halted";

export type Inheritance =
  | { inherited: true; decision: string; approved_by: string }
  | { inherited: false; reason: FallbackReason };

/** Targets and scope together, so neither can change under one approval. Order does not matter. */
export function campaignDigest(targets: readonly string[], scope: readonly string[]): string {
  const set = (values: readonly string[]) => [...new Set(values)].sort();
  return `sha256:${sha256(Buffer.from(jcs({ scope: set(scope), targets: set(targets) })))}`;
}

/** Nobody approves their own child change; a change whose writers are unknown is nobody's to inherit. */
function authorship(child: InheritanceInput["child"], approver: string, accounts?: readonly string[]): FallbackReason | null {
  const writers = [child.author, ...(child.committers ?? [])];
  const identities = accounts ?? (approver ? [approver] : []);
  if (!identities.length || !child.committers?.length || writers.some((login) => !login)) return "authorship-unknown";
  return writers.some((login) => identities.some((identity) => sameLogin(login, identity))) ? "self-approval" : null;
}

function fallback(input: InheritanceInput): FallbackReason | null {
  const { campaign, decision, child } = input;
  if (campaign.halted) return "halted";
  if (!decision) return "no-decision";
  if (decision.kind !== "approve" || decision.name !== "campaign-approval") return "not-campaign-approval";
  if (!attributedStrength(decision.strength, input.level)) return "weak-proof";
  if (decision.campaign !== campaign.id) return "another-campaign";
  if (child.parent_campaign !== campaign.id) return "not-a-child";
  const digest = campaignDigest(campaign.targets, campaign.scope);
  if (campaign.digest !== digest || decision.campaign_digest !== digest) return "campaign-changed";
  if (!campaign.targets.includes(child.target) || campaign.excluded?.some(({ target }) => target === child.target)) {
    return "target-outside";
  }
  const inScope = (file: string) => !file.replaceAll("\\", "/").split("/").includes("..") &&
    match([...campaign.scope], file);
  if (!campaign.scope.length || !child.paths.length || !child.paths.every(inScope)) return "outside-scope";
  if (child.protected) return "protected-change";
  const writer = authorship(child, decision.actor, decision.actor_accounts);
  if (writer) return writer;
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
