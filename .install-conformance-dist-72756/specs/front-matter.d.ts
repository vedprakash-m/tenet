import { Document, parseDocument } from "yaml";
import { type Finding } from "../core/output.js";
export type SpecMatter = {
    body: string;
    bodyLine: number;
    source: string | null;
    yaml: ReturnType<typeof parseDocument> | null;
    data: unknown;
    problem: string | null;
};
export declare function readSpecMatter(text: string): SpecMatter;
export declare function writeSpecMatter(yaml: Pick<Document, "toString">, body: string): string;
export declare function repairSpecMatter(matter: SpecMatter, data: Record<string, unknown>, body: string): string;
type MatterValidation = {
    finding: null;
    yaml: NonNullable<SpecMatter["yaml"]>;
    repairable: false;
    legacyBlessing: false;
} | {
    finding: Finding;
    repairable: boolean;
    legacyBlessing: boolean;
};
export declare function validateSpecMatter(file: string, matter: SpecMatter, commitDraft?: boolean): MatterValidation;
export declare function isDraftOutput(filename: string, records: string): boolean;
type DraftOutputOptions = {
    includeNonSpecifications?: boolean;
};
export declare function draftOutputPaths(cwd: string, records: string, options?: DraftOutputOptions): Promise<string[]>;
export declare function inventoryRevision(cwd: string): Promise<string | undefined>;
export {};
