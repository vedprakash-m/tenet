import type { Policy } from "./types.js";
export type LoopStep = {
    id: string;
    kind: string;
    card?: string;
    inputs?: string[];
    "x-lane-inputs"?: Record<string, string[]>;
    outputs?: string[];
    tools?: string;
    lanes?: string[];
};
export declare function loopStep(policy: Policy, station: string, stepId: string): Promise<LoopStep>;
export declare function firstLoopStep(policy: Policy, station: string, lane: string | null | undefined): Promise<LoopStep | undefined>;
export declare function agentLoopSteps(policy: Policy, station: string, lane: string | null | undefined): Promise<string[]>;
