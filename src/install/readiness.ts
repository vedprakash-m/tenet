import { approvalsTable, type ApprovalsTable } from "../policy/approvals-table.js";
import { listAreas, type Area } from "../policy/areas.js";
import { loadPolicy, ruleMode } from "../policy/index.js";

/** R-143. Reading only: nothing here runs a check or stops work. */
export type Criterion = "met" | "missing" | "unknown";
export type ReadinessState = "ready" | "unknown" | "declined";
type CriterionName = "owner" | "checks" | "protected-paths" | "environment" | "checks-speed-stability" | "health";
export type AreaReport = {
  name: string;
  source: Area["source"];
  owners: string[];
  state: ReadinessState;
  criteria: Record<CriterionName, Criterion>;
  lanes_held: ("express" | "quick")[];
};
export type ReadinessReport = { areas: AreaReport[]; approvals: ApprovalsTable };

export async function readinessReport(
  cwd: string,
  health: Readonly<Record<string, ReadinessState>> = {},
): Promise<ReadinessReport> {
  const policy = await loadPolicy({ cwd });
  const pinned = Object.keys(policy.checks ?? {}).some((name) => !name.startsWith("x-"));
  const guarded = ruleMode(policy, "protected-surfaces") === "enforce";
  const areas = listAreas(policy).map((area): AreaReport => {
    const holding = health[area.name];
    const criteria: AreaReport["criteria"] = {
      owner: area.owners.length ? "met" : "missing",
      checks: pinned ? "met" : "missing",
      "protected-paths": guarded ? "met" : "missing",
      // Nothing records these yet, so they are never assumed.
      environment: "unknown",
      "checks-speed-stability": "unknown",
      health: holding === "ready" ? "met" : holding === "declined" ? "missing" : "unknown",
    };
    const state: ReadinessState = holding === "declined"
      ? "declined"
      : Object.values(criteria).every((value) => value === "met") ? "ready" : "unknown";
    return {
      name: area.name, source: area.source, owners: area.owners, state, criteria,
      lanes_held: state === "ready" ? [] : ["express", "quick"],
    };
  });
  return { areas, approvals: approvalsTable(policy) };
}

export function readinessText(report: ReadinessReport): string {
  const table = report.approvals;
  const lines = report.areas.length ? [] : ["No areas: declare `areas` in tenet.yaml or add a CODEOWNERS file."];
  for (const area of report.areas) {
    const open = Object.entries(area.criteria).filter(([, value]) => value !== "met");
    lines.push(`${area.name}: ${area.state} (owners: ${area.owners.join(", ") || "none"})`);
    if (open.length) lines.push(`  not met: ${open.map(([name, value]) => `${name} ${value}`).join(", ")}`);
    if (area.lanes_held.length) {
      lines.push(`  not ready for ${area.lanes_held.join(" or ")} work (report only; Tenet does not stop it)`);
    }
  }
  lines.push(`Human decisions by lane: express ${table.express}, quick ${table.quick}, careful ${table.careful}, ` +
    `deep ${table.deep}; protected changes ${table.protected} (report only)`);
  return lines.join("\n") + "\n";
}
