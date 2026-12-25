import type { Policy } from "../policy/index.js";
import type { Decision } from "../types/generated.js";
import { sameLogin, type DecisionAnswerEvent } from "./decisions.js";

/** Whether an account belongs to someone the policy lists as an owner, and is not a bot's. */
function ownerAccount(policy: Pick<Policy, "owners" | "bots">, login: string): boolean {
  const listed = (entries: readonly { forge_accounts?: readonly string[] }[] | undefined) =>
    (entries ?? []).some(({ forge_accounts }) => forge_accounts?.some((account) => sameLogin(account, login)));
  return listed(policy.owners) && !listed(policy.bots);
}

/**
 * Whether an answer the recorder has kept can change the proof card, so the same head is evaluated again from its
 * latest test results. Someone the policy does not list starts no signed work unless their answer was accepted.
 */
export function needsRecheck(event: DecisionAnswerEvent, decision: Decision | null,
  policy: Pick<Policy, "level" | "approvals" | "owners" | "bots"> | undefined, pr: { mergedAt?: string }): boolean {
  if (decision?.kind === "waive" && decision.name === "accept-health-regression" ||
      decision?.kind === "approve" && decision.name === "approve-definition") return true;
  if (pr.mergedAt) return false;
  if (decision?.name === "campaign-approval" || decision?.name === "change-policy") return true;
  if (!policy?.approvals || policy.level !== "verify" && policy.level !== "assure") return false;
  if (decision?.name === "approve-definition") return true;
  if (!ownerAccount(policy, event.actor_login)) return false;
  if (event.kind === "pull_request_review") {
    return ["approved", "changes_requested", "dismissed"].includes(event.state.toLowerCase());
  }
  return event.edited === true;
}
