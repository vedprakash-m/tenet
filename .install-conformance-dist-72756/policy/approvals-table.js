import { message } from "../core/messages.js";
import { policyError } from "./errors.js";
export const approvalLanes = ["express", "quick", "careful", "deep"];
const defaults = { express: 0, quick: 0, careful: 1, deep: 2 };
/** A project may only raise a number. */
export function checkApprovals(policy) {
    for (const lane of approvalLanes) {
        const declared = policy.approvals?.[lane];
        if (declared === undefined || declared >= defaults[lane])
            continue;
        const name = `approvals.${lane}`;
        throw policyError("TN-POLICY-LOOSEN", message("TN-POLICY-LOOSEN", { layer: "tenet.yaml", name }), { file: "tenet.yaml" });
    }
}
export function approvalsTable(policy) {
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
export function requiredApprovals(policy, lane, change = {}) {
    const table = approvalsTable(policy);
    return {
        humans: Math.max(table[lane], change.current ?? 0),
        assurance: change.protected ? table.protected : null,
    };
}
