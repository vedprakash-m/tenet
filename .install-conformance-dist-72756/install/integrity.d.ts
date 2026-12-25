import type { PreflightOptions } from "./types.js";
export type ReleaseIntegrity = {
    package: string;
    version: string;
    integrity: string;
    warning?: string;
};
export declare function installedPackageVersion(): Promise<string>;
export declare function installedLocalIntegrity(): Promise<string>;
type NpmViewResult = {
    status: number | null;
    stdout: string;
    stderr: string;
};
type NpmViewRunner = (args: string[], options: {
    cwd: string;
}) => Promise<NpmViewResult>;
export declare function runNpmView(args: string[], options: {
    cwd: string;
}): Promise<NpmViewResult>;
export declare function localIntegrityWarning(packageName: string, version: string, registry?: boolean | "unchecked"): string;
export type IntegrityDependencies = {
    registry?: (packageName: string, version: string) => Promise<string | null>;
    npmView?: NpmViewRunner;
};
export declare function usesCustomRegistry(cwd: string, run?: NpmViewRunner): Promise<boolean>;
export declare function releaseIntegrity(options: PreflightOptions, dependencies?: IntegrityDependencies, command?: "init" | "upgrade"): Promise<ReleaseIntegrity>;
export {};
