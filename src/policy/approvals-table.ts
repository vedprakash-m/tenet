import { message } from "../core/messages.js";
import type { TenetYaml } from "../types/generated.js";
import { policyError } from "./errors.js";

/** R-145: human decisions by lane. Policy data only: the gate does not read this table yet. */
export type ApprovalLane = "express" | "quick" | "careful" | "deep";
export type ApprovalsTable = Record<ApprovalLane, number> & { protected: "forge-verified" | "person-present" };

export const approvalLanes: readonly ApprovalLane[] = ["express", "quick", "careful", "deep"];
const defaults: Record<ApprovalLane, number> = { express: 0, quick: 0, careful: 1, deep: 2 };

type Declared = Pick<TenetYaml, "approvals" | "level">;

/** A project may only raise a number. */
export function checkApprovals(policy: Declared): void {
  for (const lane of approvalLanes) {
    const declared = policy.approvals?.[lane];
    if (declared === undefined || declared >= defaults[lane]) continue;
    const name = `approvals.${lane}`;
    throw policyError(
      "TN-POLICY-LOOSEN",
      message("TN-POLICY-LOOSEN", { layer: "tenet.yaml", name }),
      { file: "tenet.yaml" },
    );
  }
}

export function approvalsTable(policy: Declared): ApprovalsTable {
  checkApprovals(policy);
  const declared = policy.approvals;
  return {
    express: declared?.express ?? defaults.express,
    quick: declared?.quick ?? defaults.quick,
    careful: declared?.careful ?? defaults.careful,
    deep: declared?.deep ?? defaults.deep,
    protected: policy.level === "assure" ? "person-present" : declared?.protected ?? "forge-verified",
  };
}

/** `current` is what the project requires today; the table is added to it as a floor, never a replacement. */
export function requiredApprovals(
  policy: Declared,
  lane: ApprovalLane,
  change: { protected?: boolean; current?: number } = {},
): { humans: number; assurance: ApprovalsTable["protected"] | null } {
  const table = approvalsTable(policy);
  return {
    humans: Math.max(table[lane], change.current ?? 0),
    assurance: change.protected ? table.protected : null,
  };
}
