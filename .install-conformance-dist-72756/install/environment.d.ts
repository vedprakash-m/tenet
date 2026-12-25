import type { PreflightEnvironment } from "./types.js";
export declare function localProfileRoot(environment?: PreflightEnvironment): string | undefined;
export declare function localProfileRoots(environment?: PreflightEnvironment): Partial<Record<string, string>> | undefined;
export declare function windowsCommandShimRequired(environment: PreflightEnvironment, detectedMcpHosts: string[]): string[] | undefined;
