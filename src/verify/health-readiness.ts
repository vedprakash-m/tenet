export type AreaReadiness = "ready" | "unknown" | "declined";

type ApplicableIssue = { id: string; areas: readonly string[] | null };
export type ReadinessIssue = ApplicableIssue & (
  | { kind: "gap"; first_observed_at: string | null }
  | { kind: "regression" | "provenance" }
);
type AreaResult = { state: AreaReadiness; issues: string[] };
type ReadinessResult = { areas: Record<string, AreaResult>; unmatched: ApplicableIssue[] };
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
): ReadinessResult {
  const now = at.getTime();
  const active = issues.map((issue) => ({ issue, state: readinessFromIssue(issue, now) }));
  const areaNames = Object.keys(areas).sort();
  const readiness = Object.fromEntries(areaNames.map((area) => {
    const applicable = active.filter(({ issue }) => issue.areas === null || issue.areas.includes(area));
    const state = applicable.reduce((prior, current) =>
      severity[current.state] > severity[prior] ? current.state : prior, areas[area]!);
    const ids = [...new Set(applicable.map(({ issue }) => issue.id))].sort();
    return [area, { state, issues: ids }];
  }));
  const unmatched = issues.flatMap(({ id, areas: scope }): ApplicableIssue[] => {
    if (scope === null) return areaNames.length ? [] : [{ id, areas: null }];
    const missing = [...new Set(scope.filter((area) => !Object.hasOwn(areas, area)))].sort();
    return missing.length ? [{ id, areas: missing }] : [];
  });
  unmatched.sort((left, right) => Buffer.compare(Buffer.from(left.id), Buffer.from(right.id)));
  return { areas: readiness, unmatched };
}

/** Report only the readiness hold. Other rules still determine admission. */
export function healthHoldsLane(readiness: AreaReadiness, lane: Lane, gate: Gate, enforced: boolean): boolean {
  return enforced && readiness !== "ready" && (lane === "express" || lane === "quick") && gate !== "in-flight";
}
