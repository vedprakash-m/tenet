// CP-0029, R-108: who may answer a named decision because a holder of the right delegated it, at one instant.
// Every record must come from trusted state (the record store), never from the change under review; `owners`
// is the base policy's list. Anything this cannot fully check counts as absent. It never states proof strength.
import { jcs } from "../core/hash.js";
import { validate } from "../core/schema.js";
import type { Decision } from "../types/generated.js";
import { sameLogin } from "./decisions.js";

export interface DelegationRecord {
  decision: Decision;
  /** The forge's time of the reply or review that gave it. */
  issued_at: string;
  /** The forge's time of the withdrawal, when there is one. */
  withdrawn_at?: string;
}

export interface DelegationInput {
  records: readonly DelegationRecord[];
  owners: ReadonlyArray<{ id: string; forge_accounts?: readonly string[] }>;
  /** Actors who hold this right themselves; delegated actors are never among the givers. */
  holders: readonly string[];
  /** The exact decision name being answered. */
  name: string;
  work: string;
  /** The forge's time of the answer. */
  at: string;
  /** The forge login that opened the change. */
  change_author: string;
  /** The least proof the delegated decision itself needs. */
  required_strength: "forge-verified" | "person-present";
}

export interface DelegationResult {
  /** Extra actors who may answer; empty leaves the request as it was. */
  actors: string[];
  /** Delegate to the id of the delegation that admits them. */
  via: Record<string, string>;
  ignored: { id: string; reason: string }[];
}

/** The right to delegate, and changes to the trust controls, stay with their holders. */
const neverDelegated = new Set(["delegate", "change-policy", "widen-permission", "amend-vision"]);

function instant(value: unknown): number {
  const match = typeof value === "string" ? /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,3})?Z$/u.exec(value) : null;
  if (!match) return Number.NaN;
  const time = Date.parse(match[0]);
  // Date.parse rolls 30 February over to March; such a date is malformed, not later.
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(match[1]!) ? time : Number.NaN;
}

function scopeOf(value: unknown): { to: string; work: readonly string[] | "*" } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { to, work, ...rest } = value as Record<string, unknown>;
  // An extra key may be a restriction this version cannot apply.
  if (Object.keys(rest).length || typeof to !== "string" || !to) return null;
  if (work === "*") return { to, work };
  return Array.isArray(work) && work.length && work.every((item) => typeof item === "string" && item)
    ? { to, work: work as string[] } : null;
}

export function delegatedActors(input: DelegationInput): DelegationResult {
  const result: DelegationResult = { actors: [], via: {}, ignored: [] };
  const at = instant(input.at);
  const records = input.records.filter((record) => typeof record?.decision?.id === "string");
  const only = (id: string) => {
    const [first, ...others] = input.owners.filter((owner) => owner.id === id);
    return others.length ? undefined : first;
  };

  const check = (record: DelegationRecord, scope: ReturnType<typeof scopeOf>): string | null => {
    const { decision } = record;
    if (!validate("decision", decision).ok || decision.kind !== "delegate" || !scope ||
        decision.name !== undefined && decision.name !== "delegate") return "malformed";
    const issued = instant(record.issued_at);
    const expiry = instant(decision.expiry);
    if (![at, issued, expiry].every(Number.isFinite)) return "malformed";
    const copies = records.filter((other) => other.decision.id === decision.id);
    if (new Set(copies.map((other) => jcs([other.decision, other.issued_at]))).size > 1) return "conflicting";
    if (copies.some(({ withdrawn_at }) => withdrawn_at !== undefined && !(at < instant(withdrawn_at)))) return "withdrawn";
    if (at < issued) return "not-yet-given";
    if (at >= expiry) return "expired";
    if (neverDelegated.has(input.name)) return "not-delegable";
    if (decision.target !== input.name) return "other-decision";
    if (scope.work !== "*" && !scope.work.includes(input.work)) return "other-work";
    const strength = decision.proof.strength;
    if (strength !== "person-present" &&
        !(strength === "forge-verified" && input.required_strength === "forge-verified")) return "weak-proof";
    const giver = only(decision.actor);
    if (!giver || !input.holders.includes(decision.actor)) return "giver-lacks-right";
    const delegate = only(scope.to);
    const accounts = delegate?.forge_accounts ?? [];
    if (!accounts.length || scope.to === decision.actor ||
        accounts.some((account) => giver.forge_accounts?.some((other) => sameLogin(account, other)))) {
      return "no-such-delegate";
    }
    if (!input.change_author || accounts.some((account) => sameLogin(account, input.change_author))) return "own-change";
    return null;
  };

  for (const record of records) {
    const scope = scopeOf(record.decision.scope);
    const id = record.decision.id!;
    let reason: string | null;
    // A record that cannot be read is absent, never an error that stops other decisions.
    try { reason = check(record, scope); } catch { reason = "malformed"; }
    if (reason) result.ignored.push({ id, reason });
    else if (!Object.hasOwn(result.via, scope!.to)) {
      result.actors.push(scope!.to);
      result.via[scope!.to] = id;
    }
  }
  result.actors.sort();
  return result;
}
