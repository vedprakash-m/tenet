export type AreaReadiness = "ready" | "unknown" | "declined";

type ApplicableIssue = { id: string; areas: readonly string[] | null };
export type ReadinessIssue = ApplicableIssue & (
  | { kind: "gap"; first_observed_at: string | null }
  | { kind: "regression" | "provenance"; first_observed_at?: string | null }
);
type AreaResult = { state: AreaReadiness; issues: string[] };
type ReadinessResult = { areas: Record<string, AreaResult>; unmatched: ApplicableIssue[] };
export type Lane = "express" | "quick" | "careful" | "deep";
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

function declinedAt(issue: ReadinessIssue, integration?: { state: string; first_observed_at: string | null }): number | undefined {
  const value = issue.kind === "gap" || issue.kind === "provenance" ? issue.first_observed_at : undefined;
  const observed = Date.parse(value ?? (issue.kind === "provenance" ? integration?.first_observed_at ?? "" : ""));
  if (!Number.isFinite(observed)) return undefined;
  if (issue.kind === "gap") return observed + gracePeriodMs;
  if (issue.kind !== "provenance") return undefined;
  if (issue.areas !== null && value) return observed;
  return integration?.state === "declined" ? observed + gracePeriodMs : undefined;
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

/** A gap can hold only work opened after its durable observation reached the decline boundary. */
export function healthAdmission(input: {
  readiness: Readonly<Record<string, { state: AreaReadiness }>>;
  issues: readonly ReadinessIssue[]; areas: readonly string[]; opened: string | undefined; at: Date;
  lane: Lane | undefined; enforced: boolean;
  integrations?: readonly { commit: string; state: string; first_observed_at: string | null }[];
}): { areas: string[]; issues: string[] } | undefined {
  const opened = Date.parse(input.opened ?? "");
  const now = input.at.getTime();
  if (!input.lane || !input.enforced || !Number.isFinite(opened) || !Number.isFinite(now) || opened > now) return undefined;
  const affected = new Set<string>();
  const issues = new Set<string>();
  for (const issue of input.issues) {
    const integration = input.integrations?.find(({ commit }) => commit === issue.id);
    const declined = declinedAt(issue, integration);
    if (declined === undefined || opened <= declined || now < declined) continue;
    for (const area of input.areas) {
      const known = input.readiness[area]?.state;
      const state = known === "unknown" && issue.kind === "provenance" && integration?.state === "declined" ? "declined" : known;
      if (state !== "declined" || issue.areas !== null && !issue.areas.includes(area) ||
          !healthHoldsLane(state, input.lane, "intake", input.enforced)) continue;
      affected.add(area);
      issues.add(issue.id);
    }
  }
  return affected.size ? { areas: [...affected].sort(), issues: [...issues].sort() } : undefined;
}
