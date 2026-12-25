import { type SpecSection } from "./parse.js";
type Reader = (path: string) => string | null;
type CitationBlock = {
    start: number;
    end: number;
    text: string;
    hash: string;
};
export type AnchorRecord = {
    hash: string;
    start: number | null;
    end: number | null;
    blessed_at_rev: string | null;
};
export declare function citationParts(cite: string): {
    kind: "path";
    path: string;
    start: number;
    end: number;
} | {
    kind: "test";
    path: string;
    segments: string[];
} | {
    kind: "doc";
    path: string;
    slug: string;
} | null;
export declare function testSegmentsResolve(text: string, segments: string[]): boolean;
export declare function testBlock(text: string, segments: string[]): CitationBlock | null;
export declare function docSection(path: string, text: string, slug: string): {
    section: SpecSection;
    start: number;
    end: number;
} | null;
export declare function anchorBlock(cite: string, readFile: Reader): CitationBlock | null;
export declare function anchorsFor(section: SpecSection, readFile: Reader): {
    anchors: Record<string, string>;
    texts: Record<string, string>;
};
export declare function anchorRecordsFor(section: SpecSection, readFile: Reader, blessedAtRev: string): {
    anchors: Record<string, string>;
    records: Record<string, AnchorRecord>;
};
export declare function relocate(anchor: {
    hash: string;
    line_count: number;
}, file: string): {
    start: number;
    end: number;
} | {
    matches: number;
};
export {};
