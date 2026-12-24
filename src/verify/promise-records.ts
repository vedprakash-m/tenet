import { jcs, sha256 } from "../core/hash.js";
import { fail } from "../core/output.js";
import type { Event } from "../types/generated.js";
import type { RecordsStore } from "./records.js";
import { projectContinuingPromise, type PromiseObservation as ProjectedObservation } from "./continuing-promises.js";

export type PromotedPromise = {
  id: string;
  claim_id: string;
  owner?: string;
  proving_cases: string[];
  selector?: Record<string, unknown>;
  promoted_at: string;
  state: "held";
};

type PromiseDecision = {
  name: string;
  kind: string;
  actor: string;
  at: string;
  proof?: { strength?: string };
  local?: boolean;
  replacement?: { id: string; proving_cases: string[] };
  evidence?: Array<{ case: string; passed: boolean; at: string }>;
};

type PromiseObservation = {
  id: string;
  promiseId: string;
  kind: "failure" | "escape" | "incident" | "failed-audit" | "restore";
  source: string;
  observedAt: string;
};

function invalid(message: string): never {
  throw fail("TN-SCHEMA", message, "Repair the continuing-promise record and retry.");
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function utc(value: unknown): number {
  const match = typeof value === "string" ? /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(value) : null;
  if (!match?.[1]) invalid("Promise time must be UTC.");
  const normalized = `${match[1]}.${(match[2] ?? "").padEnd(3, "0")}Z`;
  const time = Date.parse(normalized);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== normalized) invalid("Promise time must be a real UTC instant.");
  return time;
}

function cases(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || !value.every(nonempty) || new Set(value).size !== value.length) {
    invalid("A continuing promise needs distinct proving cases.");
  }
  return value as string[];
}

export function promoteContinuingPromises(events: readonly Event[], close: Pick<Event, "work" | "time" | "data">, verified: boolean): PromotedPromise[] {
  if (!verified || !["checked", "integrated"].includes(String(close.data?.endpoint))) return [];
  const claims = new Map<string, Record<string, unknown>>();
  for (const event of events) {
    if (event.type !== "claim.stated" || event.work !== close.work) continue;
    const claim = object(event.data?.claim);
    if (claim?.lifetime !== "continuing") continue;
    if (!nonempty(claim.id)) invalid("A continuing claim needs an ID.");
    const previous = claims.get(claim.id);
    if (previous && jcs(previous) !== jcs(claim)) invalid(`Continuing claim ${claim.id} has conflicting declarations.`);
    claims.set(claim.id, claim);
  }
  if (!claims.size) return [];
  const time = close.time;
  utc(time);
  return [...claims.values()].map((claim) => {
    const selector = object(claim.selector);
    return {
      id: `sha256:${sha256(jcs([close.work, claim.id]))}`,
      claim_id: claim.id as string,
      ...(nonempty(claim.owner) ? { owner: claim.owner } : {}),
      proving_cases: cases(claim["x-proving-cases"]),
      ...(selector ? { selector } : {}),
      promoted_at: time!,
      state: "held" as const,
    };
  }).sort((left, right) => left.id.localeCompare(right.id));
}

export function promotedPromise(events: readonly Event[], id: string): PromotedPromise | undefined {
  for (const event of [...events].reverse()) {
    const records = event.data?.["x-continuing-promises"];
    if (!Array.isArray(records)) continue;
    const record = records.find((item) => object(item)?.id === id);
    if (record) return record as PromotedPromise;
  }
  return undefined;
}

export function promiseDecisionEvidence(events: readonly Event[], id: string): Array<{ case: string; passed: boolean; at: string }> {
  return events.flatMap((event) => {
    const data = event.data;
    if (event.type !== "evidence.recorded" || data?.kind !== "promise-evidence" ||
        (data.promise ?? data.promise_id) !== id || !nonempty(data.case) || !event.time ||
        (event.by !== "verifier" && event.by !== "tenet-recorder")) return [];
    return [{ case: data.case, passed: data.result === "pass", at: event.time }];
  });
}

export async function keepPromiseObservation(
  store: Pick<RecordsStore, "read" | "write">, work: string, observation: PromiseObservation, actor: string,
): Promise<{ path: string; kept: boolean }> {
  if (actor !== "verifier" && actor !== "tenet-recorder") {
    throw fail("TN-WORK-AUTHORITY", "Only the verifier may admit a continuing-promise observation.", "Have the verifier record the source and time.");
  }
  if (!/^(?:pr-[1-9][0-9]*|CP-[0-9A-HJKMNP-TV-Z]{4,52})$/.test(work) || !nonempty(observation.id) ||
      !nonempty(observation.promiseId) || !nonempty(observation.source) ||
      !["failure", "escape", "incident", "failed-audit", "restore"].includes(observation.kind)) invalid("Invalid promise observation.");
  utc(observation.observedAt);
  const path = `promises/${work}/observations/${sha256(jcs([work, observation.id]))}.json`;
  const body = `${jcs({ ...observation, actor })}\n`;
  for (let retry = 0; retry < 9; retry += 1) {
    const snapshot = await store.read([path]);
    const previous = snapshot.files[path];
    if (previous !== undefined) {
      if (previous !== body) invalid(`Promise observation ${observation.id} already holds different content.`);
      return { path, kept: true };
    }
    if (await store.write(snapshot, { [path]: body }, `tenet: promise observation ${work}`)) return { path, kept: true };
  }
  return { path, kept: false };
}

export async function projectStoredPromise(
  store: Pick<RecordsStore, "read">, work: string, promise: { id: string; promotedAt: string }, asOf: string,
) {
  if (!/^(?:pr-[1-9][0-9]*|CP-[0-9A-HJKMNP-TV-Z]{4,52})$/.test(work)) invalid("Invalid promise work ID.");
  const prefix = `promises/${work}/observations/`;
  const snapshot = await store.read([prefix]);
  const observations: ProjectedObservation[] = Object.entries(snapshot.files).filter(([name]) => name.startsWith(prefix)).map(([name, raw]) => {
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { invalid(`Invalid stored promise observation ${name}.`); }
    const value = object(parsed);
    if (!value || (value.actor !== "verifier" && value.actor !== "tenet-recorder") || !nonempty(value.id) ||
        !nonempty(value.promiseId) || !nonempty(value.source) || !nonempty(value.observedAt) ||
        !["failure", "escape", "incident", "failed-audit", "restore"].includes(String(value.kind))) invalid(`Invalid stored promise observation ${name}.`);
    utc(value.observedAt);
    return { id: value.id, promiseId: value.promiseId, kind: value.kind as ProjectedObservation["kind"], observedAt: value.observedAt };
  });
  return projectContinuingPromise(promise, observations, asOf);
}

export function applyPromiseDecision(
  promise: { id: string; owner?: string; proving_cases: string[]; promoted_at: string },
  decision: PromiseDecision,
): { state: "retired" | "replaced"; promise: string; replacement?: { id: string; proving_cases: string[] } } {
  if (!promise.owner || decision.actor !== promise.owner || decision.kind !== "approve" ||
      (decision.proof?.strength !== "forge-verified" && decision.proof?.strength !== "person-present" &&
       !(decision.proof?.strength === "local" && decision.local === true))) {
    throw fail("TN-WORK-AUTHORITY", "Only the promise owner may approve replacement or retirement.", "Ask the owner to approve this promise.");
  }
  const at = utc(decision.at);
  if (at <= utc(promise.promoted_at)) invalid("A promise decision must follow promotion.");
  if (decision.name === "retire-promise") return { state: "retired", promise: promise.id };
  if (decision.name !== "replace-promise" || !decision.replacement || !nonempty(decision.replacement.id)) invalid("Unknown promise decision.");
  const replacement = decision.replacement!;
  const required = cases(replacement.proving_cases);
  const covered = new Set<string>();
  for (const evidence of decision.evidence ?? []) {
    const time = utc(evidence.at);
    if (evidence.passed && time > utc(promise.promoted_at) && time <= at && required.includes(evidence.case)) covered.add(evidence.case);
  }
  if (covered.size !== required.length) invalid("Replacement needs fresh passing evidence for every proving case.");
  return { state: "replaced", promise: promise.id, replacement: { id: replacement.id, proving_cases: required } };
}
