import { match } from "../policy/selectors.js";
import type { Change } from "../policy/types.js";

export type PromiseObservation = {
  id: string;
  promiseId: string;
  observedAt: string;
  kind: "failure" | "escape" | "incident" | "failed-audit" | "restore";
};

export type ContinuingPromise = { id: string; promotedAt: string };
export type PromiseState = {
  state: "held" | "defeated";
  since: string;
  observations: string[];
};

export type PromiseScope = {
  paths?: string[];
  area?: { name: string; dependencyPaths?: string[] };
};

export type PromiseImpactChange = Exclude<Change, string | string[]> & { areas?: string[] };
export type PromiseImpact = "affected" | "unaffected" | "unknown";


type TimedObservation = { time: number; observation: PromiseObservation };

function instant(value: string, label: string): number {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new RangeError(`Invalid ${label} time: ${value}`);
  return time;
}

/** Project an already promoted promise from observations already admitted for its scope. */
export function projectContinuingPromise(
  promise: ContinuingPromise,
  observations: readonly PromiseObservation[],
  asOf: string,
): PromiseState {
  const start = instant(promise.promotedAt, "promotion");
  const end = instant(asOf, "as-of");
  if (start > end) throw new RangeError("The promise had not been promoted at the evaluation time.");

  const admitted = new Map<string, TimedObservation>();
  let latest = start;
  for (const observation of observations) {
    if (observation.promiseId !== promise.id) continue;
    const time = instant(observation.observedAt, "observation");
    if (time <= start || time > end) continue;
    const prior = admitted.get(observation.id);
    if (prior && (prior.time !== time || prior.observation.kind !== observation.kind)) {
      throw new Error(`Promise ${promise.id} has a conflicting observation: ${observation.id}.`);
    }
    admitted.set(observation.id, { time, observation });
    latest = Math.max(latest, time);
  }

  if (latest === start) return { state: "held", since: promise.promotedAt, observations: [] };
  const current = [...admitted.values()].filter((entry) => entry.time === latest);
  const contradictions = current.filter(({ observation }) => observation.kind !== "restore");
  return {
    state: contradictions.length ? "defeated" : "held",
    since: new Date(latest).toISOString().replace(/\.000Z$/, "Z"),
    observations: (contradictions.length ? contradictions : current)
      .map(({ observation }) => observation.id)
      .sort(),
  };
}

/** A path or area match is sufficient even when another input is missing. */
export function continuingPromiseImpact(scope: PromiseScope, change: PromiseImpactChange): PromiseImpact {
  const ownPaths = scope.paths ?? [];
  const dependencies = scope.area?.dependencyPaths ?? [];
  const wholeArea = dependencies.length === 0 ? scope.area?.name : undefined;

  if (match(ownPaths, change) || match(dependencies, change) ||
      (wholeArea !== undefined && change.areas?.includes(wholeArea))) return "affected";

  const usesPaths = ownPaths.length > 0 || dependencies.length > 0;
  const hasPaths = change.paths !== undefined || Boolean(change.path || change.before || change.after);
  if ((usesPaths && !hasPaths) || (wholeArea !== undefined && change.areas === undefined) ||
      (!usesPaths && wholeArea === undefined)) return "unknown";

  return "unaffected";
}
