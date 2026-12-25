import type { InitResult, PendingManifest, PreflightOptions, PreflightResult, LocalManifest, WriteSet } from "./types.js";
import { type ReleaseIntegrity } from "./integrity.js";
export type WritePlanOptions = PreflightOptions & {
    force?: boolean;
    command?: "init" | "upgrade";
    preparedIntegrity?: ReleaseIntegrity;
};
export type ApplyPlanOptions = {
    fault?: {
        after?: "pending" | string | number;
    };
    localProfileRoot?: string;
    offline?: boolean;
};
export declare function managedLocalManifest(cwd: string): Promise<LocalManifest | null>;
export declare function validateLocalPath(itemPath: string, localProfileRoot: string | undefined): Promise<string>;
export declare function planWriteSet(input?: PreflightResult | WritePlanOptions, supplied?: WritePlanOptions): Promise<WriteSet>;
export declare function applyPlan(plan: WriteSet, options?: ApplyPlanOptions): Promise<InitResult>;
export declare function resumePendingPlan(cwd: string, preflight: PreflightResult, options?: ApplyPlanOptions): Promise<InitResult | null>;
export declare function readPendingPlan(cwd: string, localProfileRoot?: string): Promise<PendingManifest | null>;
