export type BindingRunner = {
    kind: "vitest" | "jest" | "node:test" | "pytest" | "go" | "ctrf" | "other";
};
export type BindingCapabilityLevel = "enforced" | "declared" | "none";
export type BindingCapability = {
    host: string;
    capability: "instructions" | "skills" | "mcp" | "protected-write-refusal";
    level: BindingCapabilityLevel;
};
export type AgentsMdBuildResult = {
    wrote: string[];
    unchanged: string[];
    collisions: string[];
    capabilities: BindingCapability[];
};
export type SkillListItem = {
    name: string;
    source: "kit" | "project";
    path: string;
    digest: string;
    overrides: string | null;
};
export type SkillListResult = {
    skills: SkillListItem[];
};
type BindingOptions = {
    cwd?: string;
    kitPath?: string;
    runner?: BindingRunner | null;
    check?: boolean;
    stdin?: NodeJS.ReadableStream;
    stdout?: NodeJS.WritableStream;
    now?: () => Date;
    environment?: {
        kitPath?: string;
    };
};
export declare function renderAgentsMdBlock(kitPath: string, version: string, runner: BindingRunner | null): Promise<string>;
export declare function renderHostPointerBlock(version: string): string;
export declare function renderMcpValue(version: string, packageName: string, local: boolean): Record<string, unknown>;
export declare function buildAgentsMd(options?: BindingOptions): Promise<AgentsMdBuildResult>;
export declare function skillList(options?: {
    cwd?: string;
    kitPath?: string;
    host?: string;
    stdin?: NodeJS.ReadableStream;
    stdout?: NodeJS.WritableStream;
    now?: () => Date;
}): Promise<SkillListResult>;
export {};
