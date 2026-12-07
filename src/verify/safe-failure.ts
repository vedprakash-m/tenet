import { observeTrust, type TrustGuarantee, type TrustObservation, type TrustObservationInput } from "./trust.js";

type WireObject = Record<string, unknown>;
type Conclusion = "success" | "neutral" | "failure";
type PolicyLevel = "observe" | "protect" | "verify" | "assure" | "explore" | string;

export type RequiredOutcomeInput = WireObject & {
  level?: PolicyLevel;
  situation?: string;
  state?: string;
  trust?: TrustObservation | TrustObservationInput;
  trust_observation?: TrustObservation | TrustObservationInput;
  waiver?: unknown;
  override?: unknown;
  as_of?: string;
  evaluated_at?: string;
  evidence_valid_until?: string;
};
export type RequiredOutcome = {
  conclusion: Conclusion;
  guarantee: TrustGuarantee;
  reasons: string[];
  degraded: string[];
  accepted_without_verification?: boolean;
  label?: "accepted-without-verification";
  t4_attested?: boolean;
  claim_state?: "unsatisfied";
};

function object(value: unknown): WireObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as WireObject
    : undefined;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function highLevel(level: PolicyLevel | undefined): boolean {
  return level === "verify" || level === "assure";
}

function normalizedTrust(input: RequiredOutcomeInput): TrustObservation | undefined {
  const candidate = input.trust ?? input.trust_observation;
  if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
    const trust = candidate as TrustObservationInput;
    if ("guarantee" in trust) {
      const guaranteed = trust.guarantee;
      if (guaranteed === "enforced*" || guaranteed === "detected" ||
          guaranteed === "advisory" || guaranteed === "unavailable") {
        const asOf = typeof trust.observed_at === "string"
          ? input.as_of ?? input.evaluated_at ?? trust.observed_at
          : input.as_of ?? input.evaluated_at ?? new Date(0).toISOString();
        return { ...observeTrust(trust, asOf), guarantee: guaranteed };
      }
    }
    const asOf = input.as_of ?? input.evaluated_at ?? (
      typeof trust.observed_at === "string" ? trust.observed_at : new Date(0).toISOString()
    );
    return observeTrust(trust, asOf);
  }
  if (input.t1 !== undefined || input.t2 !== undefined || input.t3 !== undefined ||
      input.t4 !== undefined || input.merge_requires_status !== undefined ||
      input.pr_opened_by_agent_session_for !== undefined) {
    return observeTrust(input as TrustObservationInput, input.as_of ?? input.evaluated_at ?? new Date(0).toISOString());
  }
  return undefined;
}

function overrideActive(input: RequiredOutcomeInput): boolean {
  if (input.override === true) return true;
  const waiver = object(input.waiver) ?? object(input.override);
  if (!waiver || (waiver.kind !== "waive" && waiver.name !== "override" && waiver.override !== true)) return false;
  const expiry = typeof waiver.expiry === "string"
    ? Date.parse(waiver.expiry)
    : Number.NaN;
  const now = Date.parse(input.as_of ?? input.evaluated_at ?? "");
  return !Number.isFinite(expiry) || !Number.isFinite(now) || now < expiry;
}

function degradation(situation: string | undefined): string | undefined {
  switch (situation) {
    case "records-not-kept":
    case "store-loss":
      return "results not kept";
    case "report-missing":
      return "not checked: test report missing";
    case "report-malformed":
      return "not checked: test report malformed";
    case "zero-cases":
      return "not checked: 0 test cases discovered";
    case "ci-unavailable":
      return "not checked: bundle refused (TN-RECORD-BUNDLE)";
    case "check-timeout":
      return "not checked: check timed out";
    case "check-failed":
      return "check failed after its tests passed";
    case "policy-failed":
      return "policy failed to load at head; using previous policy from base (tenet.yaml)";
    default:
      return undefined;
  }
}

function adverse(situation: string | undefined, high: boolean, input: RequiredOutcomeInput): boolean {
  if (situation === "all-clear" || situation === "none" || situation === undefined) {
    const evaluation = object(input.evaluation);
    return input.conclusion === "failure" || evaluation?.conclusion === "failure";
  }
  if (situation === "no-acceptance" && input.lane === "explore") return false;
  if (situation === "review-unobservable" && !high) return false;
  if (situation === "signature-unavailable" || situation === "key-unavailable") return high;
  return true;
}

function alwaysFailure(situation: string | undefined): boolean {
  return situation === "check-failed";
}

export function requiredOutcome(input: RequiredOutcomeInput): RequiredOutcome {
  const evaluation = object(input.evaluation);
  const level = input.level ?? (typeof evaluation?.level === "string" ? evaluation.level : undefined);
  const high = highLevel(level);
  const evaluatedAt = input.evaluated_at ?? (typeof evaluation?.evaluated_at === "string"
    ? evaluation.evaluated_at
    : undefined);
  const validUntil = input.evidence_valid_until ?? evaluation?.evidence_valid_until;
  const expired = typeof evaluatedAt === "string" &&
    typeof validUntil === "string" &&
    Date.parse(evaluatedAt) >= Date.parse(validUntil);
  const situation = expired ? "evidence-expired" : input.situation ?? (
    typeof input.state === "string" ? input.state :
      typeof evaluation?.situation === "string" ? evaluation.situation : undefined
  );
  const trust = normalizedTrust(input);
  const accepted = overrideActive(input);
  const degradationReason = degradation(situation);
  const degraded = degradationReason === undefined ? [] : [degradationReason];
  const reasons = trust?.reasons ? [...trust.reasons] : [];
  if (accepted) reasons.push("accepted-without-verification");
  if (expired) reasons.push("evidence-expired");
  const unavailableTrust = high && (trust === undefined || trust.guarantee === "unavailable");
  if (unavailableTrust) degraded.push("required trust control unavailable");
  const failed = adverse(situation, high, input) || unavailableTrust;
  const conclusion: Conclusion = accepted
    ? "neutral"
    : failed
      ? high || alwaysFailure(situation) ? "failure" : "neutral"
      : "success";
  const guarantee: TrustGuarantee = accepted
    ? "advisory"
    : trust?.guarantee ?? (high ? "unavailable" : "advisory");
  const output: RequiredOutcome = {
    conclusion,
    guarantee,
    reasons: unique(reasons),
    degraded: unique(degraded),
  };
  if (accepted) {
    output.accepted_without_verification = true;
    output.label = "accepted-without-verification";
  }
  if (trust?.t4_attested !== undefined) output.t4_attested = trust.t4_attested;
  if (expired) output.claim_state = "unsatisfied";
  return output;
}
