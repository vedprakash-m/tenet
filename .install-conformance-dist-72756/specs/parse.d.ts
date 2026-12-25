import { type SpecMatter } from "./front-matter.js";
import type { Finding } from "../types/generated.js";
export type Requirement = {
    id: string;
    text: string;
    origin: "observed" | "documented" | "asked" | "inferred" | null;
    cites: string[];
    serves: string[];
    scope: string | null;
    adopted_by: string | null;
};
export type ConflictOrQuestion = {
    id: string;
    checked: boolean;
    section: string | null;
    text: string;
    resolution?: string;
    answer?: string;
};
export type SpecSection = {
    slug: string;
    heading: string;
    level: string | null;
    text: string;
    digest: string;
    requirements: Requirement[];
    vision_items: Requirement[];
    conflicts: ConflictOrQuestion[];
    questions: ConflictOrQuestion[];
    applies_to: string[];
    state: string;
    blessed_digest: string | null;
    blessed_at_rev: string | null;
    anchors: Record<string, string>;
    blessed_copy: string | null;
    flags: string[];
    owner: string | null;
};
export type ParsedDoc = {
    path: string;
    front: Record<string, unknown> | null;
    sections: SpecSection[];
    problems: Finding[];
};
type ParseOptions = {
    prefix?: string;
};
type RequirementOptions = ParseOptions & {
    line?: number;
    file?: string;
};
export declare function parseRequirement(input: string | Record<string, string>, opts?: RequirementOptions): Requirement | Finding;
export declare function specificationBody(text: string): string;
export declare function lineNeedsSpecificationId(section: SpecSection, source: string, prefix: string): boolean;
export declare function isOpenSpecItem(item: ConflictOrQuestion, field: "conflicts" | "questions"): boolean;
export declare function isEscalationDocument(doc: ParsedDoc): boolean;
export declare function isSpecificationDocument(doc: ParsedDoc): boolean;
export declare function openItemsFor(doc: ParsedDoc, section: SpecSection, field: "conflicts" | "questions"): ConflictOrQuestion[];
export declare function parseDoc(path: string, text: string, opts?: ParseOptions): ParsedDoc;
export declare function specMatter(doc: ParsedDoc): SpecMatter;
export declare function itemLine(item: object): number | null;
export declare function sectionLocation(section: SpecSection): {
    heading: number;
    start: number;
};
export {};
