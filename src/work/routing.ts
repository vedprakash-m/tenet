import { jcs } from "../core/hash.js";
import type { Event } from "../types/generated.js";

type GateObservation = {
  id: string;
  work: string;
  station: string;
  subject: unknown;
  policy: string;
  disposition: string;
  verdict: string;
};

export const failingEvaluations = 3;

function gateObservation(event: Event): GateObservation | null {
  const { station, subject, policy_revision, verdict, disposition } = event.data ?? {};
  if (event.type !== "gate" || typeof station !== "string" || subject === undefined ||
      typeof policy_revision !== "string" || typeof verdict !== "string" || typeof disposition !== "string") return null;
  return { id: event.id, work: event.work, station, subject, policy: policy_revision, verdict, disposition };
}

// Depends on unapproved #151 D8. An advisory refusal routes as advance without resetting the counter.
export function workGateRoute(event: Pick<GateObservation, "verdict" | "disposition">) {
  if (event.disposition === "records" || event.disposition === "advises" || event.verdict === "advance") return "advance";
  return event.verdict === "human-gate" ? "human-gate" : "refuse";
}

export function consecutiveFailures(events: readonly Event[], work: string, station: string, threshold = failingEvaluations) {
  const seen = new Set<string>();
  let count = 0;
  let trigger: string | null = null;
  for (const source of events) {
    const gate = gateObservation(source);
    if (!gate || gate.work !== work || gate.station !== station) continue;
    const id = jcs([gate.work, gate.station, gate.subject, gate.policy]);
    if (seen.has(id)) continue;
    seen.add(id);
    if (gate.verdict === "advance") { count = 0; trigger = null; }
    else if (gate.disposition === "blocks") {
      count++;
      if (count === threshold) trigger = gate.id;
    }
  }
  return { count, trigger };
}
