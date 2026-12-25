import type { Finding, TenetYaml } from "../types/generated.js";
import type { Policy, PolicyOptions, RuleMode } from "./types.js";
export type PolicyContext = {
    cwd: string;
    ref?: string;
    codeowners?: string;
    policy?: Policy;
    frontMatterOwners?: Map<string, string>;
};
/** The level the policy asks for, also when this version cannot enforce `assure` yet and loads it as `observe`. */
export declare function requestedLevel(policy: {
    level?: string | undefined;
    findings?: readonly Finding[] | undefined;
}): string | undefined;
export declare function loadPolicy(options?: PolicyOptions): Promise<Policy>;
export declare function ruleMode(policy: Pick<TenetYaml, "level" | "rules" | "standard">, rule: string): RuleMode;
export declare function codeownerEntries(text: string | undefined): Array<{
    pattern: string;
    owners: string[];
    line: number;
}>;
export declare function codeownerPattern(pattern: string): string;
export declare function areaFor(filename: string): string | undefined;
export declare function ownersFor(filename: string): string[];
export declare function registryRules(): readonly string[];
export declare function contextForPolicy(policy: Policy): PolicyContext;
export declare function healthAreaDefinitions(policy: Policy): Map<string, {
    source: "tenet.yaml" | "codeowners";
    paths: string[];
    patterns: string[];
    owners: string[];
    dependencies?: string[];
}>;
