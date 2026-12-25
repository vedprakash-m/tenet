import { type ParsedDoc } from "./parse.js";
type LadderOptions = {
    cwd?: string;
    specs_dir?: string;
    files?: string[];
    includeNonSpecifications?: boolean;
    texts?: Map<string, string>;
};
export type LadderEntry = {
    path: string;
    level: string | null;
    doc: ParsedDoc;
};
export declare function ladder(options?: LadderOptions): Promise<LadderEntry[]>;
export {};
