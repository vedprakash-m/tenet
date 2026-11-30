import { ruleMode } from "../policy/modes.js";
import { match } from "../policy/selectors.js";
import type {
  BacktestManifest,
  GateClaim,
  GateDecision,
  GateDisposition,
  GateEvidence,
  GateInput,
  GateNext,
  GatePassRule,
  GatePassRuleValue,
  GateResult,
  GateRuleMode,
  GateStrength,
  GateVerdict,
  MergedPolicyClaim,
  PolicyLayer,
} from "../types/cp0050-local-types.js";

export class GatePolicyError extends Error {
  constructor(readonly code: "TN-POLICY-INCOMPATIBLE" | "TN-POLICY-LOOSEN") {
    super(code === "TN-POLICY-INCOMPATIBLE"
      ? "Claim requirements have no compatible intersection."
      : "A later policy layer loosens the claim requirement.");
    this.name = "GatePolicyError";
  }
}

const provenanceRank: Record<string, number> = {
  local: 0,
  ci: 1,
  "ci-observed": 2,
};
const independenceRank: Record<string, number> = {
  self: 0,
  "same-definition": 1,
  "different-definition": 2,
  "different-model-family": 3,
  person: 4,
};

function same(value: unknown, other: unknown): boolean {
  return JSON.stringify(value) === JSON.stringify(other);
}

function axisAtLeast(actual: string | undefined, required: string | undefined, rank: Record<string, number>): boolean {
  if (!required) return true;
  if (!actual) return false;
  return (rank[actual] ?? -1) >= (rank[required] ?? Number.POSITIVE_INFINITY);
}

function strengthAtLeast(actual: GateStrength | undefined, required: GateStrength | undefined): boolean {
  return axisAtLeast(actual?.provenance, required?.provenance, provenanceRank) &&
    axisAtLeast(actual?.independence, required?.independence, independenceRank);
}

function passRuleObject(rule: GatePassRuleValue): GatePassRule {
  return typeof rule === "string" ? { kind: rule } : rule;
}

function passRuleSatisfied(claim: GateClaim, evidence: GateEvidence): boolean {
  const rule = passRuleObject(claim.pass_rule);
  if (rule.kind === "binary") return evidence.result === "pass";
  const cases = evidence.cases;
  if (rule.kind === "probabilistic") {
    if (!cases || cases.executed === 0) return false;
    const rate = cases.passed / cases.executed;
    return rate >= (rule.rate ?? 1) && cases.executed >= (rule.runs ?? 1);
  }
  if (rule.kind === "baseline-relative") {
    const current = evidence.payload?.current;
    const baseline = evidence.payload?.baseline;
    if (typeof current !== "number" || typeof baseline !== "number" || !Number.isFinite(baseline)) return false;
    return current <= baseline * (1 + (rule.tolerance ?? 0));
  }
  return false;
}

function evidenceMatches(input: GateInput, claim: GateClaim, evidence: GateEvidence): boolean {
  const expected = input.policy.evaluation_inputs ?? {};
  if (!same(evidence.subject, input.subject)) return false;
  if (!evidence.claims.includes(claim.id) || !claim.methods.includes(evidence.method)) return false;
  if (!strengthAtLeast(evidence.strength, claim.required_strength)) return false;
  if (evidence.valid_until !== undefined && Date.parse(evidence.valid_until) <= Date.parse(input.evaluated_at)) return false;
  if (evidence.producer?.policy_revision !== expected.policy_digest) return false;
  for (const [name, digest] of Object.entries(expected)) {
    if (evidence.inputs?.[name] !== digest) return false;
  }
  const cases = evidence.cases;
  if (cases && (cases.expected !== cases.executed || cases.passed !== cases.executed)) return false;
  return passRuleSatisfied(claim, evidence);
}

function decisionTargets(decision: GateDecision, claimId: string): boolean {
  return (decision.target ?? decision.claim) === claimId;
}

function scopeMatches(input: GateInput, decision: GateDecision): boolean {
  const scope = decision.scope ?? {};
  if (!decision.subject || !same(decision.subject, input.subject)) return false;
  if (!decision.proof.policy_revision ||
      decision.proof.policy_revision !== input.policy.evaluation_inputs?.policy_digest) return false;
  if (scope.work !== undefined && scope.work !== input.work.id) return false;
  if (scope.station !== undefined && scope.station !== input.work.station) return false;
  if (scope.acceptance_digest !== undefined &&
      scope.acceptance_digest !== input.policy.evaluation_inputs?.acceptance_digest) return false;
  if (decision.acceptance_digest !== undefined &&
      decision.acceptance_digest !== input.policy.evaluation_inputs?.acceptance_digest) return false;
  return decision.expiry === undefined || Date.parse(decision.expiry) > Date.parse(input.evaluated_at);
}

function isApprovalClaim(claim: GateClaim): boolean {
  return claim.class === "approval" || claim.type.startsWith("approve-");
}

function isTrustClaim(claim: GateClaim): boolean {
  return claim.rule === "protected-surfaces";
}

function claimState(input: GateInput, claim: GateClaim): {
  result: "satisfied" | "waived" | "failed" | "unsatisfied" | "unknown";
  reason?: string;
} {
  if (claimApplicabilityUnknown(input, claim)) {
    return { result: "unknown", reason: "TN-GATE-UNKNOWN" };
  }
  const relevant = input.decisions.filter((decision) =>
    decisionTargets(decision, claim.id) && scopeMatches(input, decision));
  const selfWaiver = relevant.find((decision) => decision.kind === "waive" &&
    decision.actor === (input.work.author_of_change ?? decision.author_of_change));
  if (selfWaiver && claim.waivable !== false) {
    return { result: "failed", reason: "TN-GATE-SELF-WAIVE" };
  }
  if (claim.waivable !== false && relevant.some((decision) => decision.kind === "waive")) {
    return { result: "waived" };
  }
  if (isApprovalClaim(claim)) {
    return relevant.some((decision) => decision.kind === "approve")
      ? { result: "satisfied" }
      : { result: "unsatisfied" };
  }
  if (input.evidence.some((evidence) => evidenceMatches(input, claim, evidence))) {
    return { result: "satisfied" };
  }
  if (input.decisions.some((decision) =>
    decision.kind === "approve" && decisionTargets(decision, claim.id))) {
    return { result: "unsatisfied", reason: "TN-GATE-APPROVE-NOT-EVIDENCE" };
  }
  const matching = input.evidence.filter((evidence) =>
    evidence.claims.includes(claim.id) &&
    same(evidence.subject, input.subject) &&
    claim.methods.includes(evidence.method));
  if (matching.some((evidence) =>
    evidence.result === "unknown" || evidence.result === "inconclusive")) {
    return { result: "unknown" };
  }
  return matching.some((evidence) => evidence.result === "fail")
    ? { result: "failed" }
    : { result: "unsatisfied" };
}

function claimApplicabilityUnknown(input: GateInput, claim: GateClaim): boolean {
  const selector = claim.selector;
  if (selector.areas?.length) {
    const declared = new Set([
      ...Object.keys(input.policy.areas ?? {}),
      ...(input.work.areas ?? []),
    ]);
    if (selector.areas.some((area) => !declared.has(area))) return true;
    if (input.work.areas === undefined) return true;
  }
  if (selector.paths?.length && !input.work.paths) return true;
  if (selector.station !== undefined && !input.work.station) return true;
  if (selector.lane !== undefined && !input.work.lane) return true;
  if (selector.work_type !== undefined && !input.work.work_type) return true;
  return false;
}

function claimApplicable(input: GateInput, claim: GateClaim): boolean {
  const selector = claim.selector;
  const pathsMatch = selector.paths === undefined ||
    Boolean(input.work.paths?.some((itemPath) => match(selector.paths ?? [], itemPath)));
  const areasMatch = selector.areas === undefined ||
    Boolean(input.work.areas?.some((area) => selector.areas?.includes(area)));
  return (selector.station === undefined || selector.station === input.work.station) &&
    (selector.lane === undefined || selector.lane === input.work.lane) &&
    (selector.work_type === undefined || selector.work_type === input.work.work_type) &&
    pathsMatch &&
    areasMatch;
}

function strongerStrength(current: GateStrength | undefined, next: GateStrength | undefined): GateStrength {
  const strongerAxis = (left: string | undefined, right: string | undefined, rank: Record<string, number>) =>
    (rank[left ?? ""] ?? -1) >= (rank[right ?? ""] ?? -1) ? left : right;
  const provenance = strongerAxis(current?.provenance, next?.provenance, provenanceRank);
  const independence = strongerAxis(current?.independence, next?.independence, independenceRank);
  const result: GateStrength = {};
  if (provenance !== undefined) result.provenance = provenance;
  if (independence !== undefined) result.independence = independence;
  return result;
}

function axisLoosened(
  previous: string | undefined,
  next: string | undefined,
  rank: Record<string, number>,
): boolean {
  return previous !== undefined &&
    next !== undefined &&
    (rank[next] ?? -1) < (rank[previous] ?? -1);
}

export function mergePolicy(layers: PolicyLayer[]): MergedPolicyClaim {
  if (layers.length === 0) throw new GatePolicyError("TN-POLICY-INCOMPATIBLE");
  const first = layers[0]?.claim;
  if (!first) throw new GatePolicyError("TN-POLICY-INCOMPATIBLE");
  let merged = {
    ...first,
    pass_rule: passRuleObject(first.pass_rule),
  };
  for (const { claim } of layers.slice(1)) {
    if (claim.type !== merged.type) throw new GatePolicyError("TN-POLICY-INCOMPATIBLE");
    const methods: string[] = merged.methods.filter((method) => claim.methods.includes(method));
    if (methods.length === 0) throw new GatePolicyError("TN-POLICY-INCOMPATIBLE");
    if (axisLoosened(
      merged.strength?.provenance,
      claim.strength?.provenance,
      provenanceRank,
    ) || axisLoosened(
      merged.strength?.independence,
      claim.strength?.independence,
      independenceRank,
    )) {
      throw new GatePolicyError("TN-POLICY-LOOSEN");
    }
    const nextPassRule = passRuleObject(claim.pass_rule);
    if (merged.pass_rule.kind !== nextPassRule.kind) {
      throw new GatePolicyError("TN-POLICY-INCOMPATIBLE");
    }
    const passRule: GatePassRule = { ...merged.pass_rule };
    if (merged.pass_rule.kind === "baseline-relative") {
      if ((nextPassRule.tolerance ?? 0) > (merged.pass_rule.tolerance ?? 0)) {
        throw new GatePolicyError("TN-POLICY-LOOSEN");
      }
      passRule.tolerance = Math.min(
        nextPassRule.tolerance ?? Number.POSITIVE_INFINITY,
        merged.pass_rule.tolerance ?? Number.POSITIVE_INFINITY,
      );
    } else if (merged.pass_rule.kind === "probabilistic") {
      if ((nextPassRule.rate ?? 0) < (merged.pass_rule.rate ?? 0) ||
          (nextPassRule.runs ?? 0) < (merged.pass_rule.runs ?? 0)) {
        throw new GatePolicyError("TN-POLICY-LOOSEN");
      }
      passRule.rate = Math.max(nextPassRule.rate ?? 0, merged.pass_rule.rate ?? 0);
      passRule.runs = Math.max(nextPassRule.runs ?? 0, merged.pass_rule.runs ?? 0);
    }
    merged = {
      type: merged.type,
      methods,
      strength: strongerStrength(merged.strength, claim.strength),
      pass_rule: passRule,
    };
  }
  return {
    methods: merged.methods,
    strength: merged.strength ?? {},
    pass_rule: merged.pass_rule,
  };
}

type GateMatch = {
  row: number;
  verdict: GateVerdict;
  reason: string;
  rule: string;
  claimId: string | null;
  next?: GateNext;
};

function claimNext(input: GateInput, claim: GateClaim, reason?: string): GateNext {
  if (isApprovalClaim(claim)) return { who: "owner", action: "request-decision", command: "tenet decide" };
  if (reason === "TN-GATE-APPROVE-NOT-EVIDENCE") {
    return { who: "ci", action: "wait-for-evidence", command: null };
  }
  const result = claimState(input, claim).result;
  if (result === "failed") {
    return (input.rounds_remaining ?? input.work.rounds_remaining ?? 0) > 0
      ? { who: "builder", action: "revise", command: null }
      : { who: "owner", action: "decide", command: "tenet decide" };
  }
  return { who: "ci", action: "wait-for-evidence", command: null };
}

function rowMatches(input: GateInput): Array<GateMatch> {
  const candidates = input.claims.filter((claim) =>
    (claim.selector.station === undefined || !input.work.station ||
      claim.selector.station === input.work.station) &&
    (claim.selector.lane === undefined || !input.work.lane ||
      claim.selector.lane === input.work.lane) &&
    (claim.selector.work_type === undefined || !input.work.work_type ||
      claim.selector.work_type === input.work.work_type));
  const claims = candidates.filter((claim) =>
    claimApplicable(input, claim) && !claimApplicabilityUnknown(input, claim));
  const matches: GateMatch[] = [];
  if (input.frozen === true || input.work.frozen === true) {
    matches.push({ row: 1, verdict: "refuse", reason: "TN-GATE-FROZEN", rule: "always-enforce", claimId: null });
  }
  const conflict = input.conflict !== undefined ? input.conflict !== null :
    input.work.in_conflict === true || (input.work.conflict_heads?.length ?? 0) > 1;
  if (conflict) {
    matches.push({
      row: 2,
      verdict: "refuse",
      reason: "TN-GATE-CONFLICT",
      rule: "always-enforce",
      claimId: null,
      next: { who: "owner", action: "resolve", command: "tenet resolve" },
    });
  }
  if (candidates.some((claim) => claimApplicabilityUnknown(input, claim))) {
    matches.push({
      row: 3,
      verdict: "refuse",
      reason: "TN-GATE-UNKNOWN",
      rule: "always-enforce",
      claimId: null,
      next: { who: "builder", action: "fix", command: "tenet fix" },
    });
  }
  if ((input.policy as { incompatible?: boolean }).incompatible === true) {
    matches.push({
      row: 4,
      verdict: "refuse",
      reason: "TN-POLICY-INCOMPATIBLE",
      rule: "always-enforce",
      claimId: null,
      next: { who: "builder", action: "fix", command: "tenet fix" },
    });
  }
  if (input.stop !== null && input.stop !== undefined || input.work.stop_threshold_met) {
    matches.push({
      row: 5,
      verdict: "refuse",
      reason: "TN-GATE-STOP",
      rule: "stop-threshold",
      claimId: null,
      next: { who: "owner", action: "escalate", command: "tenet escalate" },
    });
  }
  for (const claim of claims.filter((candidate) => isTrustClaim(candidate))) {
    const state = claimState(input, claim);
    if (state.result !== "satisfied" && state.result !== "waived") {
      matches.push({
        row: 6,
        verdict: "human gate",
        reason: "TN-GATE-TRUST",
        rule: "protected-surfaces",
        claimId: claim.id,
        next: { who: "owner", action: "request-change-policy", command: "tenet decide" },
      });
    }
  }
  const review = input.review ?? input.work.review_state;
  if (review && (review.status !== "complete" || review.requires_human === true)) {
    matches.push({
      row: 7,
      verdict: "human gate",
      reason: "TN-GATE-REVIEW",
      rule: "review-converged",
      claimId: null,
      next: { who: "owner", action: "adjudicate", command: "tenet decide" },
    });
  }
  for (const claim of claims.filter((candidate) => !isTrustClaim(candidate)).sort((left, right) =>
    left.id.localeCompare(right.id))) {
    const state = claimState(input, claim);
    if (state.result === "satisfied" || state.result === "waived") continue;
    const reason = state.reason ?? "TN-GATE-CLAIM";
    matches.push({
      row: 8,
      verdict: "refuse",
      reason,
      rule: claim.rule,
      claimId: claim.id,
      next: claimNext(input, claim, state.reason),
    });
  }
  return matches;
}

function modeFor(input: GateInput, match: GateMatch): GateRuleMode {
  return ruleMode(input.policy, match.rule);
}

export function evaluateGate(input: GateInput): GateResult {
  const claims = [...input.claims].map((claim) => {
    const state = claimState(input, claim);
    return state.reason
      ? { id: claim.id, result: state.result, reason: state.reason }
      : { id: claim.id, result: state.result };
  }).sort((left, right) => left.id.localeCompare(right.id));
  const matches = rowMatches(input);
  const verdict: GateVerdict = matches.some((match) => match.verdict === "refuse")
    ? "refuse"
    : matches.some((match) => match.verdict === "human gate")
      ? "human gate"
      : "advance";
  const modes = matches.map((match) => modeFor(input, match));
  const disposition: GateDisposition = modes.some((mode) => mode === "enforce")
    ? "blocks"
    : modes.some((mode) => mode === "advise")
      ? "advises"
      : "records";
  const reasons = [...new Set(matches.map((match) => match.reason))];
  const modeValue = (match: GateMatch) => {
    const mode = modeFor(input, match);
    return mode === "enforce" ? 2 : mode === "advise" ? 1 : 0;
  };
  const leadMatch = matches
    .filter((match) => match.verdict === verdict)
    .sort((left, right) =>
      left.row - right.row ||
      modeValue(right) - modeValue(left) ||
      (left.claimId ?? "").localeCompare(right.claimId ?? ""))[0];
  const blockingIndex = modes.indexOf("enforce");
  const blocking = blockingIndex >= 0 ? matches[blockingIndex] : undefined;
  const next = leadMatch?.next ?? { who: null, action: "advance", command: null };
  return {
    claims,
    verdict,
    disposition,
    ...(leadMatch ? { lead: leadMatch.reason } : {}),
    reasons,
    next,
    ...(blocking ? {
      blocking: {
        row: blocking.row,
        rule: blocking.rule,
        claim_id: blocking.claimId,
        reason: blocking.reason,
      },
    } : {}),
    evaluated_at: input.evaluated_at,
    snapshot: input.snapshot ?? {
      subject: input.subject,
      policy_revision: input.policy.evaluation_inputs?.policy_digest ?? null,
    },
  };
}

export function incompatiblePolicyGate(evaluatedAt: string, snapshot: unknown = null): GateResult {
  return {
    claims: [],
    verdict: "refuse",
    disposition: "blocks",
    lead: "TN-POLICY-INCOMPATIBLE",
    reasons: ["TN-POLICY-INCOMPATIBLE"],
    next: { who: "builder", action: "fix", command: "tenet fix" },
    blocking: {
      row: 4,
      rule: "always-enforce",
      claim_id: null,
      reason: "TN-POLICY-INCOMPATIBLE",
    },
    evaluated_at: evaluatedAt,
    snapshot,
  };
}

export function validateBacktest(manifest: BacktestManifest): {
  valid: boolean;
  summary?: {
    numerator: number;
    denominator: number;
    coverage: number;
    false_block_rate: number;
    total_active_minutes: number;
    mean_active_minutes_per_pr: number;
  };
  passes_thresholds?: boolean;
  error_code?: "TN-BACKTEST-INCOMPLETE";
} {
  const complete = manifest.prs.every((row) =>
    row.incomplete !== true &&
    row.independent_adjudication !== undefined &&
    row.independent_adjudication.reason.length > 0 &&
    typeof row.active_minutes === "number" &&
    Number.isFinite(row.active_minutes) &&
    row.active_minutes >= 0);
  const coverage = manifest.prs.filter((row) =>
    row.independent_adjudication && typeof row.active_minutes === "number" &&
    row.incomplete !== true).length;
  if (!complete || coverage !== manifest.cohort_size || manifest.prs.length !== manifest.cohort_size) {
    return { valid: false, error_code: "TN-BACKTEST-INCOMPLETE" };
  }
  const numerator = manifest.prs.filter((row) =>
    row.enforced_refused && row.independent_adjudication?.warranted === false).length;
  const denominator = manifest.cohort_size;
  const totalActiveMinutes = manifest.prs.reduce((sum, row) => sum + (row.active_minutes ?? 0), 0);
  const falseBlockRate = denominator === 0 ? 0 : numerator / denominator;
  const meanActiveMinutes = denominator === 0 ? 0 : totalActiveMinutes / denominator;
  return {
    valid: true,
    summary: {
      numerator,
      denominator,
      coverage,
      false_block_rate: falseBlockRate,
      total_active_minutes: totalActiveMinutes,
      mean_active_minutes_per_pr: meanActiveMinutes,
    },
    passes_thresholds: numerator < 2 && meanActiveMinutes < 2,
  };
}
