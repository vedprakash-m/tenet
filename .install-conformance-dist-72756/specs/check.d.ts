import type { Finding } from "../types/generated.js";
export type CheckOptions = {
    cwd?: string;
    paths?: string[];
    pack?: boolean | string;
    ci?: boolean;
    base?: string;
    installedVersion?: string;
};
export type CheckSummary = {
    errors: number;
    warnings: number;
    advises: number;
};
export type CheckResult = {
    findings: Finding[];
    summary: CheckSummary;
};
export declare function check(options?: CheckOptions): Promise<CheckResult>;
