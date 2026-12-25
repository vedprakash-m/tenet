export type Severity = "error" | "warning" | "advise";
export type Finding = {
    code: string;
    severity: Severity;
    rule: string | null;
    file: string | null;
    line: number | null;
    message: string;
    fix: string;
    detail?: string;
};
export type Envelope<T = unknown> = {
    ok: boolean;
    command: string;
    version: string;
    result: T;
    errors: Finding[];
};
export declare const version: string;
export declare function fail(code: string, words: string, fix: string): Finding;
export declare function errorFinding(error: unknown): Finding | undefined;
export declare function result<T>(command: string, value: T, findings?: Finding[]): Envelope<T>;
export declare function exitCodeFor(findings: Finding[]): 0 | 1 | 2 | 3 | 4;
