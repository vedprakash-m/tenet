import { jcs } from "../core/hash.js";
import type { Event, Finding } from "../types/generated.js";
import { reduce, type ReplayPack } from "./reduce.js";

type WireObject = Record<string, unknown>;

export type ReplayTransitionStatus = "justified" | "pending-evidence" | "unjustified";
export type ReplayTransition = {
  event_id: string;
  type: string;
  status: ReplayTransitionStatus;
  reason?: string;
};
export type ReplaySnapshot = {
  work?: string;
  pack?: ReplayPack;
  pending_hours?: number;
  eligible_resolve_ids?: ReadonlySet<string> | readonly string[];
  evidence_store?: unknown;
  all_claims_satisfied?: boolean;
  accepted_without_verification?: boolean;
  [key: string]: unknown;
};
export type ReplayResult = {
  transitions: ReplayTransition[];
  state: (WireObject & { endpoint: CloseEndpoint | null }) | null;
  findings: Finding[];
};
export type CloseEndpoint =
  | "checked"
  | "integrated"
  | "implemented-unverified"
  | "cancelled"
  | "superseded";
export type CloseInput = {
  closed?: boolean;
  merged?: boolean;
  external_close?: boolean;
  all_claims_satisfied?: boolean;
  accepted_without_verification?: boolean;
  closure_kind?: "cancelled" | "superseded" | string | null;
  endpoint?: CloseEndpoint | string | null;
};
export type CandidateObservation = {
  candidate_id: string;
  candidate_revision: string;
  pr_head_satisfies_candidate: boolean;
};
export type TrustGuarantee = "enforced*" | "detected" | "advisory" | "unavailable";
export type TrustObservationInput = WireObject & {
  observation?: unknown;
  trust?: unknown;
  as_of?: string;
};
export type TrustObservation = {
  t1: boolean | null;
  t2: boolean | null;
  t3: boolean | null;
  t4: "enforced" | "declared" | "unknown";
  merge_requires_status: boolean | "unavailable";
  observed_at: string | null;
  stale: boolean;
  guarantee: TrustGuarantee;
  t4_attested?: boolean;
  reasons?: string[];
};

const sevenDays = 7 * 24 * 60 * 60 * 1000;

function object(value: unknown): WireObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as WireObject
    : undefined;
}

function timestamp(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function eventAt(event: Event): number | undefined {
  return timestamp(event.time) ?? timestamp(event.data?.evaluated_at);
}

function bool(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function first(source: WireObject, names: readonly string[]): unknown {
  for (const name of names) {
    if (Object.hasOwn(source, name)) return source[name];
  }
  return undefined;
}

function trustControl(value: unknown): boolean | null {
  if (value === true || value === "enforced" || value === "verified" || value === "attested") return true;
  if (value === false || value === "declared" || value === "spot-checked") return false;
  return null;
}

function trustT4(value: unknown): TrustObservation["t4"] {
  if (value === true || value === "enforced" || value === "attested") return "enforced";
  if (value === false || value === "declared" || value === "spot-checked") return "declared";
  return "unknown";
}

function requiredStatus(value: unknown): TrustObservation["merge_requires_status"] {
  return value === true ? true : value === false ? false : "unavailable";
}

function observationSource(input: TrustObservationInput): WireObject {
  return object(input.observation) ?? object(input.trust) ?? input;
}

export function observeTrust(
  input: TrustObservationInput,
  asOf: string,
): TrustObservation {
  const source = observationSource(input);
  const trust = object(source.trust);
  const controls = trust ?? source;
  const t1 = trustControl(first(controls, ["t1", "T1", "t1_protected_verifier"]));
  const t2 = trustControl(first(controls, ["t2", "T2", "t2_signed_identity"]));
  const t3 = trustControl(first(controls, ["t3", "T3", "t3_human_decision_proof"]));
  const rawT4 = trustT4(first(controls, ["t4", "T4", "t4_credential_separation"]));
  const mergeValue = first(controls, [
    "merge_requires_status",
    "required_status",
    "branch_protection_enforced",
  ]);
  const merge = requiredStatus(mergeValue === undefined
    ? first(source, ["merge_requires_status", "required_status", "branch_protection_enforced"])
    : mergeValue);
  const observedAt = typeof source.observed_at === "string"
    ? source.observed_at
    : typeof input.observed_at === "string"
      ? input.observed_at
      : null;
  const observed = observedAt === null ? Number.NaN : Date.parse(observedAt);
  const now = Date.parse(asOf);
  if (!Number.isFinite(now)) throw new RangeError("invalid trust asOf");
  const stale = !Number.isFinite(observed) ||
    source.stale === true ||
    now - observed > sevenDays;
  const openedBy = input.pr_opened_by_agent_session_for ?? source.pr_opened_by_agent_session_for;
  const decisionActor = input.decision_actor_account ?? source.decision_actor_account;
  const hostT4 = input.host_t4_attested ?? source.host_t4_attested;
  const normalizedSharedAccount = source.t4_attested === false ||
    (Array.isArray(source.reasons) && source.reasons.includes("shared-decision-account"));
  const sharedAccount = (typeof openedBy === "string" && openedBy === decisionActor) ||
    (normalizedSharedAccount && hostT4 !== true);
  const hostAttested = hostT4 === true;
  const t4Value = hostAttested ? "enforced" : rawT4;
  const hasObservation = t1 !== null || t2 !== null || t3 !== null || t4Value !== "unknown" ||
    merge !== "unavailable" || sharedAccount;
  const holds = t1 === true &&
    t2 === true &&
    t3 === true &&
    t4Value === "enforced" &&
    merge === true &&
    Number.isFinite(observed) &&
    Number.isFinite(now) &&
    !stale &&
    (!sharedAccount || hostAttested);
  const result: TrustObservation = {
    t1,
    t2,
    t3,
    t4: t4Value,
    merge_requires_status: merge,
    observed_at: observedAt,
    stale,
    guarantee: holds ? "enforced*" : hasObservation ? "detected" : "unavailable",
  };
  if (sharedAccount) {
    result.t4_attested = hostAttested;
    if (!hostAttested) result.reasons = ["shared-decision-account"];
  }
  return result;
}

function evidenceRows(snapshot: ReplaySnapshot): WireObject[] | undefined {
  const value = snapshot.evidence_store;
  if (Array.isArray(value)) return value.map(object).filter((row): row is WireObject => row !== undefined);
  const rows = object(value);
  if (rows && Array.isArray(rows.records)) {
    return rows.records.map(object).filter((row): row is WireObject => row !== undefined);
  }
  return value === undefined ? undefined : [];
}

function visibleEvidence(
  id: unknown,
  rows: readonly WireObject[],
  evaluatedAt: number,
): boolean {
  if (typeof id !== "string") return false;
  const evidence = rows.find((row) => row.id === id);
  if (!evidence) return false;
  const recorded = timestamp(evidence.recorded_at ?? evidence.created_at);
  const validUntil = timestamp(evidence.valid_until);
  return evidence.result === "pass" &&
    (recorded === undefined || recorded <= evaluatedAt) &&
    (validUntil === undefined || evaluatedAt < validUntil);
}

function stateSegment(event: Event, byId: ReadonlyMap<string, Event>): Event[] {
  const result: Event[] = [];
  const seen = new Set<string>();
  const pending = [...event.prev];
  while (pending.length) {
    const id = pending.pop();
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    const current = byId.get(id);
    if (!current) continue;
    if (current.type === "work.moved" || current.type === "work.closed") continue;
    result.push(current);
    pending.push(...current.prev);
  }
  return result;
}

function supportingGate(
  event: Event,
  byId: ReadonlyMap<string, Event>,
  applied: ReadonlySet<string>,
  snapshot: ReplaySnapshot,
): Event | undefined {
  const movedAt = eventAt(event);
  if (movedAt === undefined) return undefined;
  const gates = stateSegment(event, byId).filter((candidate) => {
    const evaluatedAt = timestamp(candidate.data?.evaluated_at) ?? eventAt(candidate);
    return candidate.type === "gate" &&
      applied.has(candidate.id) &&
      evaluatedAt !== undefined &&
      evaluatedAt <= movedAt;
  }).sort((left, right) =>
    (eventAt(right) ?? 0) - (eventAt(left) ?? 0) || right.id.localeCompare(left.id));
  const rows = evidenceRows(snapshot);
  const gate = gates[0];
  if (gate?.data?.verdict !== "advance") return undefined;
  const argument = Array.isArray(gate.data?.argument)
    ? gate.data.argument.map(object).filter((entry): entry is WireObject => entry !== undefined)
    : [];
  if (rows === undefined || argument.length === 0) return gate;
  const evaluatedAt = timestamp(gate.data?.evaluated_at) ?? eventAt(gate) ?? movedAt;
  return argument.every((entry) =>
    entry.decision !== undefined ||
    visibleEvidence(entry.evidence ?? entry.evidence_id, rows, evaluatedAt))
    ? gate
    : undefined;
}

function explicitTransition(
  event: Event,
  snapshot: ReplaySnapshot,
): { status: ReplayTransitionStatus; reason?: string } | undefined {
  const value = snapshot.transitions;
  if (Array.isArray(value)) {
    const transition = value.map(object).find((entry) =>
      entry !== undefined && (entry.event_id === event.id || entry.id === event.id));
    if (transition &&
        (transition.status === "justified" ||
        transition.status === "pending-evidence" ||
        transition.status === "unjustified")) {
      return {
        status: transition.status,
        ...(typeof transition.reason === "string" ? { reason: transition.reason } : {}),
      };
    }
  }
  const statuses = object(snapshot.transition_status);
  const selected = statuses?.[event.id];
  if (selected === "justified" || selected === "pending-evidence" || selected === "unjustified") {
    return { status: selected };
  }
  return undefined;
}

function transitionFor(
  event: Event,
  snapshot: ReplaySnapshot,
  asOf: number,
  byId: ReadonlyMap<string, Event>,
  applied: ReadonlySet<string>,
): ReplayTransition {
  const explicit = explicitTransition(event, snapshot);
  if (explicit) return { event_id: event.id, type: event.type, ...explicit };
  if (!applied.has(event.id)) return { event_id: event.id, type: event.type, status: "unjustified" };
  if (event.type === "work.moved" && event.data?.tentative === true) {
    const pendingHours = snapshot.pack?.replay?.pending_hours ??
      snapshot.pack?.pending_hours ??
      (typeof snapshot.pending_hours === "number" ? snapshot.pending_hours : 24);
    const movedAt = eventAt(event);
    return {
      event_id: event.id,
      type: event.type,
      status: movedAt !== undefined && asOf >= movedAt + pendingHours * 3_600_000
        ? "unjustified"
        : "pending-evidence",
    };
  }
  return {
    event_id: event.id,
    type: event.type,
    status: supportingGate(event, byId, applied, snapshot) !== undefined ? "justified" : "unjustified",
  };
}

export function computeCloseEndpoint(input: CloseInput): CloseEndpoint | null {
  const kind = input.closure_kind ?? input.endpoint;
  if (kind === "cancelled" || kind === "superseded") return kind;
  const closed = input.closed === true ||
    input.external_close === true ||
    input.merged === true ||
    (typeof input.endpoint === "string" && input.endpoint.length > 0);
  if (!closed) return null;
  if (input.accepted_without_verification === true || input.all_claims_satisfied !== true) {
    return "implemented-unverified";
  }
  return input.merged === true || input.endpoint === "integrated" ? "integrated" : "checked";
}

function closedEvent(events: readonly Event[], applied: ReadonlySet<string>): Event | undefined {
  return [...events].filter((event) =>
    event.type === "work.closed" && applied.has(event.id)).sort((left, right) =>
    (eventAt(right) ?? 0) - (eventAt(left) ?? 0))[0];
}

function snapshotClaimsSatisfied(snapshot: ReplaySnapshot, event?: Event): boolean | undefined {
  const direct = bool(snapshot.all_claims_satisfied) ??
    bool(object(event?.data?.claims)?.all_satisfied) ??
    bool(event?.data?.all_claims_satisfied) ??
    bool(event?.data?.verified);
  if (direct !== undefined) return direct;
  const claims = object(snapshot.claims);
  if (claims && Array.isArray(claims.unsatisfied)) return claims.unsatisfied.length === 0;
  const evaluation = object(snapshot.evaluation);
  if (evaluation?.verdict === "advance") return true;
  if (evaluation?.verdict === "refuse" || evaluation?.verdict === "human gate") return false;
  return undefined;
}

function closeFromHistory(
  events: readonly Event[],
  snapshot: ReplaySnapshot,
  byId: ReadonlyMap<string, Event>,
  applied: ReadonlySet<string>,
): CloseEndpoint | null {
  const event = closedEvent(events, applied);
  if (!event) {
    const closure = object(snapshot.closure);
    const closureClosed = bool(closure?.closed);
    const closureMerged = bool(closure?.merged);
    const closureClaims = bool(closure?.all_claims_satisfied);
    const snapshotOverride = bool(snapshot.accepted_without_verification);
    const snapshotClaims = bool(snapshot.all_claims_satisfied);
    const snapshotClosed = bool(snapshot.closed);
    const snapshotMerged = bool(snapshot.merged);
    return closure
      ? computeCloseEndpoint({
          ...(closureClosed === undefined ? {} : { closed: closureClosed }),
          ...(closureMerged === undefined ? {} : { merged: closureMerged }),
          ...(typeof closure.endpoint === "string" ? { endpoint: closure.endpoint } : {}),
          ...(closureClaims === undefined ? {} : { all_claims_satisfied: closureClaims }),
          ...(snapshotOverride === undefined ? {} : { accepted_without_verification: snapshotOverride }),
        })
      : computeCloseEndpoint({
          ...(snapshotClaims === undefined ? {} : { all_claims_satisfied: snapshotClaims }),
          ...(snapshotOverride === undefined ? {} : { accepted_without_verification: snapshotOverride }),
          ...(typeof snapshot.endpoint === "string" ? { endpoint: snapshot.endpoint } : {}),
          ...(snapshotClosed === undefined ? {} : { closed: snapshotClosed }),
          ...(snapshotMerged === undefined ? {} : { merged: snapshotMerged }),
        });
  }
  const forge = object(event.data?.forge);
  const endpoint = typeof event.data?.endpoint === "string" ? event.data.endpoint : undefined;
  const closureKind = event.data?.closure_kind ?? event.data?.kind ?? endpoint;
  const verified = snapshotClaimsSatisfied(snapshot, event) ??
    supportingGate(event, byId, applied, snapshot) !== undefined;
  return computeCloseEndpoint({
    closed: true,
    merged: event.data?.merged === true || forge?.merged === true || endpoint === "integrated",
    all_claims_satisfied: verified,
    accepted_without_verification: snapshot.accepted_without_verification === true,
    closure_kind: typeof closureKind === "string" ? closureKind : null,
  });
}

export function replay(
  history: readonly Event[],
  snapshot: ReplaySnapshot,
  asOf: string,
): ReplayResult {
  const instant = timestamp(asOf);
  if (instant === undefined) throw new RangeError("invalid replay asOf");
  const visible = history.filter((event) => {
    const eventTime = eventAt(event);
    return eventTime === undefined || eventTime <= instant;
  });
  const pack = snapshot.pack ?? (
    typeof snapshot.pending_hours === "number" ? { pending_hours: snapshot.pending_hours } : {}
  );
  const works = [...new Set(visible.map((event) => event.work))];
  if (snapshot.work === undefined && works.length > 1) {
    throw new TypeError("work is required for mixed event streams");
  }
  const work = snapshot.work ?? works[0] ?? history[0]?.work ?? "";
  const reduced = reduce(visible, pack, asOf, {
    ...(work ? { work } : {}),
    ...(snapshot.eligible_resolve_ids !== undefined
      ? { eligibleResolveIds: snapshot.eligible_resolve_ids } : {}),
  });
  const versions = new Map<string, Event[]>();
  for (const event of visible) {
    const entries = versions.get(event.id) ?? [];
    entries.push(event);
    versions.set(event.id, entries);
  }
  const canonical = new Map<string, Event>();
  for (const [id, entries] of versions) {
    entries.sort((left, right) => jcs(left) < jcs(right) ? -1 : jcs(left) > jcs(right) ? 1 : 0);
    const event = entries[0];
    if (event) canonical.set(id, event);
  }
  const byId = canonical;
  const applied = new Set(reduced.applied);
  const selected = visible.filter((event) => event.work === work);
  const selectedIds = new Set(selected.map((event) => event.id));
  const transitionIds = [
    ...reduced.applied.filter((id) => selectedIds.has(id)),
    ...[...selectedIds].filter((id) => !applied.has(id)).sort(),
  ];
  const transitions = transitionIds.flatMap((id) => {
    const event = byId.get(id);
    return event && (event.type === "work.moved" || event.type === "work.closed")
      ? [transitionFor(event, snapshot, instant, byId, applied)]
      : [];
  });
  const state = reduced.state === null
    ? null
    : {
        ...reduced.state,
        endpoint: closeFromHistory(selected, snapshot, byId, applied),
      };
  return { transitions, state, findings: reduced.findings };
}

export function replayCandidate(input: {
  candidate_id: string;
  candidate_revision: string;
  pr_head_revision?: string;
  head_revision?: string;
}): CandidateObservation {
  const head = input.pr_head_revision ?? input.head_revision;
  return {
    candidate_id: input.candidate_id,
    candidate_revision: input.candidate_revision,
    pr_head_satisfies_candidate: head === input.candidate_revision,
  };
}
