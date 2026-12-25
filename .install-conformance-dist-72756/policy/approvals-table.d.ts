import type { TenetYaml } from "../types/generated.js";
/** R-145: human decisions by lane. Policy data only: the gate does not read this table yet. */
export type ApprovalLane = "express" | "quick" | "careful" | "deep";
export type ApprovalsTable = Record<ApprovalLane, number> & {
    protected: "forge-verified" | "person-present";
};
export declare const approvalLanes: readonly ApprovalLane[];
type Declared = Pick<TenetYaml, "approvals" | "level">;
/** A project may only raise a number. */
export declare function checkApprovals(policy: Declared): void;
export declare function approvalsTable(policy: Declared): ApprovalsTable;
/** `current` is what the project requires today; the table is added to it as a floor, never a replacement. */
export declare function requiredApprovals(policy: Declared, lane: ApprovalLane, change?: {
    protected?: boolean;
    current?: number;
}): {
    humans: number;
    assurance: ApprovalsTable["protected"] | null;
};
export {};
