export type AreaReadiness = "ready" | "unknown" | "declined";

type ApplicableIssue = { id: string; areas: readonly string[] | null };
export type ReadinessIssue = ApplicableIssue & (
  | { kind: "gap"; first_observed_at: string | null }
  | { kind: "regression" | "provenance" }
);
type AreaResult = { state: AreaReadiness; issues: string[] };
type Lane = "express" | "quick" | "careful" | "deep";
type Gate = "intake" | "in-flight" | "next-gate";

const gracePeriodMs = 24 * 60 * 60 * 1000;
const severity: Record<AreaReadiness, number> = { ready: 0, unknown: 1, declined: 2 };

function readinessFromIssue(issue: ReadinessIssue, now: number): AreaReadiness {
  if (issue.kind === "gap") {
    const observed = issue.first_observed_at === null ? NaN : Date.parse(issue.first_observed_at);
    return now - observed >= gracePeriodMs ? "declined" : "unknown";
  }
  return issue.areas === null ? "unknown" : "declined";
}

/** Fold unresolved replay facts into the other area readiness criteria. Null scope affects all areas. */
export function evaluateAreaReadiness(
  areas: Readonly<Record<string, AreaReadiness>>,
  issues: readonly ReadinessIssue[],
  at: Date,
): Record<string, AreaResult> {
  const now = at.getTime();
  const active = issues.map((issue) => ({ issue, state: readinessFromIssue(issue, now) }));
  return Object.fromEntries(Object.keys(areas).sort().map((area) => {
    const applicable = active.filter(({ issue }) => issue.areas === null || issue.areas.includes(area));
    const state = applicable.reduce((prior, current) =>
      severity[current.state] > severity[prior] ? current.state : prior, areas[area]!);
    const ids = [...new Set(applicable.map(({ issue }) => issue.id))].sort();
    return [area, { state, issues: ids }];
  }));
}

/** Report only the readiness hold. Other rules still determine admission. */
export function healthHoldsLane(readiness: AreaReadiness, lane: Lane, gate: Gate): boolean {
  return readiness !== "ready" && (lane === "express" || lane === "quick") && gate !== "in-flight";
}
