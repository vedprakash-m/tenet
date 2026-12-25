export const ruleDefaults = {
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
export const modeRank = { observe: 0, advise: 1, enforce: 2 };
export class PolicyPromotionError extends Error {
    rule;
    mode;
    code = "TN-POLICY-RULE-DECISION";
    constructor(rule, mode) {
        super(`Promoting rule ${rule} to ${mode} requires an approved change-policy decision.`);
        this.rule = rule;
        this.mode = mode;
        this.name = "PolicyPromotionError";
    }
}
function isAlpha0(standard) {
    return /(?:^|\b)(?:0\.1\.0-)?alpha\.0(?:\b|$)/.test(standard) ||
        /^(?:~|\^)?0\.1$/.test(standard);
}
export function alpha0Cap(mode, standard) {
    return isAlpha0(standard) && mode === "enforce" ? "advise" : mode;
}
/** The forge's own Actions app: a check it made could have been written by the change's own workflow. */
export const actionsAppId = 15368;
/** The standards on which `level: assure` selects that level: not an alpha or a 0.0 one, which keep their old behaviour. */
export function supportsAssure(standard) {
    return !/alpha\.\d+/.test(standard) && !standard.startsWith("~0.0") && !standard.startsWith("0.0.");
}
export function effectivePolicyLevel(level, standard) {
    if (level === "observe" || level === "protect")
        return level;
    const alpha = /alpha\.(\d+)/.exec(standard);
    if (alpha) {
        const release = Number.parseInt(alpha[1] ?? "0", 10);
        if (level === "verify")
            return release >= 1 ? level : "observe";
        return "observe";
    }
    return supportsAssure(standard) ? level : "observe";
}
export function assureHoldout(policy) {
    return policy.level !== "assure" || policy.holdout?.mode === "external";
}
export function rawRuleDefaults(level) {
    return Object.fromEntries(Object.entries(ruleDefaults).map(([rule, defaults]) => [rule, defaults[level]]));
}
export function ruleMode(policy, rule) {
    if (rule === "always-enforce")
        return "enforce";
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
export function isApprovedPolicyChange(decision) {
    return decision?.kind === "approve" &&
        decision.name === "change-policy" &&
        decision.proof?.strength !== undefined;
}
export function requirePolicyPromotion(rule, previous, next, decision) {
    if (modeRank[next] > modeRank[previous] && !isApprovedPolicyChange(decision)) {
        throw new PolicyPromotionError(rule, next);
    }
}
export function modesAtLevel(policy, level) {
    return Object.fromEntries(Object.keys(ruleDefaults).map((rule) => [
        rule,
        ruleMode({ ...policy, level }, rule),
    ]));
}
export function changeLevel(policy, target, decision) {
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
export function changeRule(policy, rule, mode, decision) {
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
