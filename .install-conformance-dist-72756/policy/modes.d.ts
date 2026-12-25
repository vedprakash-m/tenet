import type { GateLevel, GateRuleMode, PolicyDecision } from "../types/cp0050-local-types.js";
type Level = GateLevel;
export type RuleMode = GateRuleMode;
type RuleDefaults = Record<Level, RuleMode>;
export declare const ruleDefaults: Record<string, RuleDefaults>;
export declare const modeRank: Record<RuleMode, number>;
export declare class PolicyPromotionError extends Error {
    readonly rule: string;
    readonly mode: RuleMode;
    readonly code = "TN-POLICY-RULE-DECISION";
    constructor(rule: string, mode: RuleMode);
}
export declare function alpha0Cap(mode: RuleMode, standard: string): RuleMode;
/** The forge's own Actions app: a check it made could have been written by the change's own workflow. */
export declare const actionsAppId = 15368;
/** The standards on which `level: assure` selects that level: not an alpha or a 0.0 one, which keep their old behaviour. */
export declare function supportsAssure(standard: string): boolean;
export declare function effectivePolicyLevel(level: Level, standard: string): Level;
export declare function assureHoldout(policy: {
    level?: string;
    holdout?: {
        mode?: string;
    };
}): boolean;
export declare function rawRuleDefaults(level: Level): Record<string, RuleMode>;
export declare function ruleMode(policy: {
    standard?: string;
    level?: Level;
    rules?: Record<string, RuleMode>;
}, rule: string): RuleMode;
export declare function isApprovedPolicyChange(decision: PolicyDecision | undefined): boolean;
export declare function requirePolicyPromotion(rule: string, previous: RuleMode, next: RuleMode, decision?: PolicyDecision): void;
export declare function modesAtLevel(policy: {
    standard?: string;
    rules?: Record<string, RuleMode>;
}, level: Level): Record<string, RuleMode>;
export declare function changeLevel(policy: {
    standard?: string;
    level: Level;
    rules?: Record<string, RuleMode>;
}, target: Level, decision?: PolicyDecision): {
    previous_level: Level;
    level: Level;
    mode_changes: Array<{
        rule: string;
        previous_mode: RuleMode;
        mode: RuleMode;
    }>;
    warnings: string[];
};
export declare function changeRule(policy: {
    standard?: string;
    level: Level;
    rules?: Record<string, RuleMode>;
}, rule: string, mode: RuleMode, decision?: PolicyDecision): {
    rule: string;
    previous_mode: RuleMode;
    mode: RuleMode;
};
export {};
