import type {
  GateLevel,
  GateRuleMode,
  PolicyDecision,
} from "../types/cp0050-local-types.js";

type Level = GateLevel;
export type RuleMode = GateRuleMode;
type RuleDefaults = Record<Level, RuleMode>;

export const ruleDefaults: Record<string, RuleDefaults> = {
  "tests-not-weakened": { observe: "advise", protect: "enforce", verify: "enforce", assure: "enforce" },
  "protected-surfaces": { observe: "advise", protect: "enforce", verify: "enforce", assure: "enforce" },
  "acceptance-passed": { observe: "advise", protect: "advise", verify: "enforce", assure: "enforce" },
  "citations-valid": { observe: "advise", protect: "advise", verify: "enforce", assure: "enforce" },
  budget: { observe: "advise", protect: "advise", verify: "advise", assure: "enforce" },
  "stop-threshold": { observe: "advise", protect: "enforce", verify: "enforce", assure: "enforce" },
  "review-converged": { observe: "observe", protect: "advise", verify: "enforce", assure: "enforce" },
  "spec-approval": { observe: "advise", protect: "enforce", verify: "enforce", assure: "enforce" },
  "distinguishing-evidence": { observe: "observe", protect: "advise", verify: "enforce", assure: "enforce" },
  "signed-evidence": { observe: "observe", protect: "observe", verify: "enforce", assure: "enforce" },
  "person-present-policy": { observe: "observe", protect: "observe", verify: "observe", assure: "enforce" },
  "health-ratchet": { observe: "observe", protect: "advise", verify: "enforce", assure: "enforce" },
};

export const modeRank: Record<RuleMode, number> = { observe: 0, advise: 1, enforce: 2 };

export class PolicyPromotionError extends Error {
  readonly code = "TN-POLICY-RULE-DECISION";
  constructor(readonly rule: string, readonly mode: RuleMode) {
    super(`Promoting rule ${rule} to ${mode} requires an approved change-policy decision.`);
    this.name = "PolicyPromotionError";
  }
}

function isAlpha0(standard: string): boolean {
  return /(?:^|\b)(?:0\.1\.0-)?alpha\.0(?:\b|$)/.test(standard) ||
    /^(?:~|\^)?0\.1$/.test(standard);
}

export function alpha0Cap(mode: RuleMode, standard: string): RuleMode {
  return isAlpha0(standard) && mode === "enforce" ? "advise" : mode;
}

/** The forge's own Actions app: a check it made could have been written by the change's own workflow. */
export const actionsAppId = 15368;

/** The standards on which `level: assure` selects that level: not an alpha or a 0.0 one, which keep their old behaviour. */
export function supportsAssure(standard: string): boolean {
  return !/alpha\.\d+/.test(standard) && !standard.startsWith("~0.0") && !standard.startsWith("0.0.");
}

export function effectivePolicyLevel(level: Level, standard: string): Level {
  if (level === "observe" || level === "protect") return level;
  const alpha = /alpha\.(\d+)/.exec(standard);
  if (alpha) {
    const release = Number.parseInt(alpha[1] ?? "0", 10);
    if (level === "verify") return release >= 1 ? level : "observe";
    return "observe";
  }

  return supportsAssure(standard) ? level : "observe";
}

export function assureHoldout(policy: { level?: string; holdout?: { mode?: string } }): boolean {
  return policy.level !== "assure" || policy.holdout?.mode === "external";
}

export function rawRuleDefaults(level: Level): Record<string, RuleMode> {
  return Object.fromEntries(Object.entries(ruleDefaults).map(([rule, defaults]) => [rule, defaults[level]]));
}

export function ruleMode(
  policy: { standard?: string; level?: Level; rules?: Record<string, RuleMode> },
  rule: string,
): RuleMode {
  if (rule === "always-enforce") return "enforce";
  const standard = policy.standard ?? "0.1.0";
  const explicit = policy.rules?.[rule];
  const defaults = ruleDefaults[rule];
  if (!defaults && explicit === undefined) {
    const error = new Error(`Unknown policy rule ${rule}.`);
    Object.assign(error, { code: "TN-POLICY-RULE", rule });
    throw error;
  }
  const level = effectivePolicyLevel(policy.level ?? "observe", standard);
  return alpha0Cap(explicit ?? defaults?.[level] ?? "observe", standard);
}

export function isApprovedPolicyChange(decision: PolicyDecision | undefined): boolean {
  return decision?.kind === "approve" &&
    decision.name === "change-policy" &&
    decision.proof?.strength !== undefined;
}

export function requirePolicyPromotion(
  rule: string,
  previous: RuleMode,
  next: RuleMode,
  decision?: PolicyDecision,
): void {
  if (modeRank[next] > modeRank[previous] && !isApprovedPolicyChange(decision)) {
    throw new PolicyPromotionError(rule, next);
  }
}

export function modesAtLevel(
  policy: { standard?: string; rules?: Record<string, RuleMode> },
  level: Level,
): Record<string, RuleMode> {
  return Object.fromEntries(Object.keys(ruleDefaults).map((rule) => [
    rule,
    ruleMode({ ...policy, level }, rule),
  ]));
}

export function changeLevel(
  policy: { standard?: string; level: Level; rules?: Record<string, RuleMode> },
  target: Level,
  decision?: PolicyDecision,
): {
  previous_level: Level;
  level: Level;
  mode_changes: Array<{ rule: string; previous_mode: RuleMode; mode: RuleMode }>;
  warnings: string[];
} {
  const previous = modesAtLevel(policy, policy.level);
  const next = modesAtLevel(policy, target);
  for (const [rule, mode] of Object.entries(next)) {
    requirePolicyPromotion(rule, previous[rule] ?? "observe", mode, decision);
  }
  const mode_changes = Object.keys(ruleDefaults).flatMap((rule) => {
    const previousMode = previous[rule] ?? "observe";
    const mode = next[rule] ?? "observe";
    return previousMode === mode ? [] : [{ rule, previous_mode: previousMode, mode }];
  });
  return {
    previous_level: policy.level,
    level: target,
    mode_changes,
    warnings: [],
  };
}

export function changeRule(
  policy: { standard?: string; level: Level; rules?: Record<string, RuleMode> },
  rule: string,
  mode: RuleMode,
  decision?: PolicyDecision,
): { rule: string; previous_mode: RuleMode; mode: RuleMode } {
  const previous = ruleMode(policy, rule);
  requirePolicyPromotion(rule, previous, mode, decision);
  if (!["observe", "advise", "enforce"].includes(mode)) {
    const error = new Error(`Invalid rule mode ${mode}.`);
    Object.assign(error, { code: "TN-POLICY-RULE", rule });
    throw error;
  }
  const effective = effectivePolicyLevel(policy.level, policy.standard ?? "0.1.0");
  const floor = rawRuleDefaults(effective)[rule];
  if (floor !== undefined && modeRank[mode] < modeRank[floor]) {
    const error = new Error(`Policy layer tenet.yaml cannot loosen ${rule} below level ${effective} (${floor}).`);
    Object.assign(error, { code: "TN-POLICY-LOOSEN", rule, floor });
    throw error;
  }
  return { rule, previous_mode: previous, mode };
}
