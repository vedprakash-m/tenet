import { type Finding } from "../core/output.js";
import { type IntegrityDependencies, type ReleaseIntegrity } from "./integrity.js";
import type { PreflightOptions, PreflightResult } from "./types.js";
export declare function preflight(options?: PreflightOptions): Promise<PreflightResult>;
export declare const preflightInit: typeof preflight;
export declare function preflightInitIntegrity(options: PreflightOptions, dependencies?: IntegrityDependencies): Promise<{
    customRegistry: boolean;
    release: ReleaseIntegrity;
    finding?: never;
} | {
    customRegistry: boolean;
    release?: never;
    finding: Finding;
}>;
