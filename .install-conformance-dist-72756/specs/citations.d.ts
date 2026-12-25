import type { Finding } from "../types/generated.js";
import { type ParsedDoc } from "./parse.js";
type Reader = (path: string) => string | null;
export declare function resolveCitations(doc: ParsedDoc, readFile: Reader): Finding[];
export {};
