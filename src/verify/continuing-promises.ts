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
  const utc = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  if (utc) {
    const normalized = `${utc[1]}.${(utc[2] ?? "").padEnd(3, "0")}Z`;
    const time = Date.parse(normalized);
    if (Number.isFinite(time) && new Date(time).toISOString() === normalized) return time;
  }
  throw new RangeError(`Invalid ${label} time: ${value}`);
}

function observationTimeline(
  promiseId: string,
  observations: readonly PromiseObservation[],
  start: number,
  end: number,
) {
  const admitted = new Map<string, TimedObservation>();
  for (const observation of observations) {
    if (observation.promiseId !== promiseId) continue;
    const time = instant(observation.observedAt, "observation");
    const prior = admitted.get(observation.id);
    if (prior && (prior.observation.observedAt !== observation.observedAt ||
        prior.observation.kind !== observation.kind)) {
      throw new Error(`Promise ${promiseId} has a conflicting observation: ${observation.id}.`);
    }
    admitted.set(observation.id, { time, observation });
  }

  const byTime = new Map<number, { contradictions: string[]; restorations: string[] }>();
  for (const { time, observation } of admitted.values()) {
    if (time <= start || time > end) continue;
    const facts = byTime.get(time) ?? { contradictions: [], restorations: [] };
    (observation.kind === "restore" ? facts.restorations : facts.contradictions).push(observation.id);
    byTime.set(time, facts);
  }
  return [...byTime.entries()].sort(([left], [right]) => left - right);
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

  let state: PromiseState["state"] = "held";
  let since = start;
  let sources: string[] = [];
  for (const [time, { contradictions, restorations }] of observationTimeline(promise.id, observations, start, end)) {
    if (contradictions.length) {
      if (state === "held") {
        state = "defeated";
        since = time;
        sources = [];
      }
      for (const id of contradictions) sources.push(id);
    } else if (state === "defeated") {
      state = "held";
      since = time;
      sources = restorations;
    }
  }

  return {
    state,
    since: since === start ? promise.promotedAt : new Date(since).toISOString().replace(/\.000Z$/, "Z"),
    observations: sources.sort(),
  };
}

/** A path or area match is sufficient even when another input is missing. */
export function continuingPromiseImpact(scope: PromiseScope, change: PromiseImpactChange): PromiseImpact {
  const ownPaths = scope.paths ?? [];
  const dependencies = scope.area?.dependencyPaths ?? [];
  const wholeArea = dependencies.length === 0 ? scope.area?.name : undefined;

  if (match(ownPaths, change) || match(dependencies, change) ||
      (wholeArea !== undefined && change.areas?.includes(wholeArea))) return "affected";

  const usesPaths = [...ownPaths, ...dependencies].some((selector) => !selector.startsWith("!"));
  const hasPaths = change.paths !== undefined || Boolean(change.path || change.before || change.after);
  if ((usesPaths && !hasPaths) || (wholeArea !== undefined && change.areas === undefined) ||
      (!usesPaths && wholeArea === undefined)) return "unknown";

  return "unaffected";
}
