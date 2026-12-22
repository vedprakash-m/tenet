import { jcs, sha256 } from "../core/hash.js";
import { validate } from "../core/schema.js";
import { replay } from "../kernel/replay.js";
import { reduce } from "../kernel/reduce.js";
import { parseAcceptance } from "../reports/index.js";
import type { Board, Event, ProofCard } from "../types/generated.js";
import type { PullRequest } from "./forge.js";

export type OutcomeCard = Pick<ProofCard, "evaluation_id" | "acceptance_digest"> & {
  tested: Pick<ProofCard["tested"], "commit">;
  items: Array<Pick<ProofCard["items"][number], "id" | "result" | "coverage">>;
  tests: Pick<ProofCard["tests"], "report" | "failed" | "failing">;
  weakening: Pick<ProofCard["weakening"], "found">;
  rules: Array<Pick<ProofCard["rules"][number], "rule" | "mode" | "would_block">>;
  unavailable?: boolean;
  signed?: boolean;
};
export type OutcomePull = PullRequest & { touchesPacket?: boolean };

function eventFailure(code: string, detail: string): never {
  throw Object.assign(new Error(`${code}: ${detail}`), { code });
}

function eventTime(value: Date | string): string {
  return new Date(value).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function outcomeEvent(event: Omit<Event, "id"> & { time: string }): Event {
  // Encode the timestamp and use stable, content-derived entropy for an idempotent ULID.
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const timestamp = BigInt(Date.parse(event.time)) << 80n;
  let bits = timestamp + BigInt("0x" + sha256(jcs(event)).slice(0, 20));
  let id = "";
  for (let digit = 0; digit < 26; digit += 1) {
    id = alphabet.charAt(Number(bits & 31n)) + id;
    bits >>= 5n;
  }
  const result = { ...event, id };
  if (!validate("event", result).ok) eventFailure("TN-EV-SCHEMA", event.work);
  return result;
}

function reasonsFor(card: OutcomeCard, pull: OutcomePull, merged: number): string[] {
  const reasons: string[] = [];
  const acceptance = parseAcceptance(pull.body);
  if (!acceptance.items.length || acceptance.problems.length) reasons.push("no-acceptance");

  if (pull.bodyEditedAt !== null) {
    const edited = Date.parse(pull.bodyEditedAt ?? "");
    if (!Number.isFinite(edited)) reasons.push("edit-time-unknown");
    else if (edited > merged) reasons.push("edited-after-merge");
  }
  const results = new Map(card.items.map((item) => [item.id, item]));
  for (const { id } of acceptance.items) {
    const item = results.get(id);
    if (card.acceptance_digest !== acceptance.digest || item?.result !== "passed" || item.coverage !== "confirmed") {
      reasons.push(`item-not-passed:${id}`);
    }
  }
  if (card.tests.report !== "ok" || card.tests.failed !== 0 || card.tests.failing.length) reasons.push("tests-failed");
  if (card.weakening.found) reasons.push("tests-weakened");
  for (const rule of card.rules) {
    if (rule.mode === "enforce" && rule.would_block) reasons.push(`rule-refused:${rule.rule}`);
  }
  return [...new Set(reasons)];
}

export function deriveOutcome(
  card: OutcomeCard, pull: OutcomePull, existingEvents: readonly unknown[], now: Date,
): { events: Event[]; reasons: string[] } | null {
  if (card.unavailable || pull.touchesPacket || pull.mergeCommit !== card.tested.commit) return null;
  const merged = Date.parse(pull.mergedAt ?? "");
  if (!Number.isFinite(merged) || merged > now.getTime()) return null;
  const work = `pr-${pull.number}`;
  const existing: Event[] = [];
  for (const event of existingEvents) {
    if (!validate("event", event).ok) eventFailure("TN-EV-SCHEMA", work);
    const checked = event as Event;
    if (checked.work !== work) eventFailure("TN-EV-CROSS-WORK", checked.id);
    existing.push(checked);
  }
  if (existing.some(({ type }) => type === "work.closed")) return null;

  const time = eventTime(now);
  const events: Event[] = [];
  if (existing.length) {
    const replay = reduce(existing, {}, time, { work });
    const finding = replay.findings[0];
    if (finding) eventFailure(finding.code, finding.message);
    if (!replay.state || replay.held.length || replay.conflicts.length) eventFailure("TN-EV-RESOLVE", work);
  } else {
    const opened = Date.parse(pull.createdAt ?? "");
    if (!pull.title?.trim() || !Number.isFinite(opened) || opened > merged) return null;
    events.push(outcomeEvent({
      type: "work.created", work, prev: [], time: eventTime(new Date(opened)),
      by: "tenet-recorder", data: { station: "intake", lane: "quick", title: pull.title },
    }));
  }
  const history = [...existing, ...events];
  const precedes = new Set(history.flatMap(({ prev }) => prev));
  const prev = [...new Set(history.map(({ id }) => id).filter((id) => !precedes.has(id)))].sort();
  const reasons = reasonsFor(card, pull, merged);
  events.push(outcomeEvent({
    type: "work.closed", work, prev, time, by: "tenet-recorder",
    data: {
      station: "close", endpoint: reasons.length ? "implemented-unverified" : "integrated",
      claims: { all_satisfied: reasons.length === 0, unsatisfied: reasons },
      evaluation_id: card.evaluation_id, tested_commit: card.tested.commit, pr: pull.number,
      signed: card.signed === true,
    },
  }));
  return { events, reasons };
}

export type WorkOutcome = NonNullable<Board["work_outcomes"]>[number];

function quickOutcome(events: readonly Event[]): WorkOutcome | null {
  const created = events.find(({ type }) => type === "work.created");
  const closes = events.filter(({ type }) => type === "work.closed");
  const closed = closes[0];
  if (!created?.time || created.data?.lane !== "quick" || !closed?.time ||
      closes.length !== 1 || closed.by !== "tenet-recorder" || !/^pr-[1-9][0-9]*$/.test(created.work)) return null;
  const replay = reduce(events, {}, closed.time, { work: created.work });
  if (!replay.applied.includes(closed.id) || replay.held.length || replay.conflicts.length) return null;
  const data = closed.data;
  const endpoint = replay.state?.endpoint;
  if (endpoint !== "integrated" && endpoint !== "implemented-unverified") return null;
  const claims = data?.claims;
  const pr = Number(created.work.slice(3));
  if (typeof claims !== "object" || claims === null || !("all_satisfied" in claims) || !("unsatisfied" in claims) ||
      claims.all_satisfied !== (endpoint === "integrated") || !Array.isArray(claims.unsatisfied) ||
      claims.unsatisfied.some((reason) => typeof reason !== "string" || !reason) ||
      claims.all_satisfied !== (claims.unsatisfied.length === 0) ||
      !Number.isSafeInteger(pr) || data?.pr !== pr ||
      typeof data.evaluation_id !== "string" || !data.evaluation_id ||
      typeof data.tested_commit !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(data.tested_commit) ||
      typeof data.signed !== "boolean") return null;
  return {
    work: created.work, pr, lane: "quick", created_at: created.time, verified_at: closed.time, endpoint,
    claims: { all_satisfied: claims.all_satisfied, unsatisfied: claims.unsatisfied },
    evaluation_id: data.evaluation_id, tested_commit: data.tested_commit, signed: data.signed,
  };
}

export type PacketOutcomeInput = {
  work: string;
  events: readonly Event[];
  asOf: string;
  owners: readonly string[];
  testedCommit: string;
  pr?: number;
  imported?: boolean;
  definitionDigest?: string;
  criteriaDigest?: string;
  pins: Array<{ id: string; digest: string; definitionApproval: string; definitionDigest: string; writer: string }>;
  /** These bindings must come from accepted evidence for the closing evaluation. */
  closing?: { gate: string; evaluation: string; testedCommit: string; pins: string[]; builder: string; judge: string; signed: boolean };
  judgment?: { id: string; evaluation: string; testedCommit: string; actor: string; readOnly: boolean; accepted: boolean };
};

function ancestors(event: Event | undefined, events: readonly Event[]): Event[] {
  const byId = new Map(events.map((item) => [item.id, item]));
  const found = new Map<string, Event>();
  const pending = [...(event?.prev ?? [])];
  while (pending.length) {
    const id = pending.pop();
    if (id === undefined || found.has(id)) continue;
    const parent = byId.get(id);
    if (!parent) continue;
    found.set(id, parent);
    pending.push(...parent.prev);
  }
  return [...found.values()];
}

function carefulFacts(packet: PacketOutcomeInput) {
  const events = packet.events.filter((event) => event.work === packet.work &&
    (event.time === undefined || Date.parse(event.time) <= Date.parse(packet.asOf)));
  const reduced = reduce(events, {}, packet.asOf, { work: packet.work });
  const replayed = replay(events, { work: packet.work }, packet.asOf);
  const applied = new Set(reduced.applied);
  const closes = events.filter((event) => applied.has(event.id) && event.type === "work.closed");
  const closed = closes.length === 1 ? closes[0] : undefined;
  const created = events.find((event) => applied.has(event.id) && event.type === "work.created");
  const endpoint = replayed.state?.endpoint;
  const lane = reduced.state?.lane;
  const clean = !packet.imported && !!created?.time && !!closed?.time &&
    (lane === "careful" || lane === "deep") && (endpoint === "checked" || endpoint === "integrated") &&
    reduced.conflicts.length === 0 && reduced.held.length === 0;
  return { created, closed, endpoint, lane, clean, applied: events.filter(({ id }) => applied.has(id)) };
}

function carefulEvidence(packet: PacketOutcomeInput, facts: ReturnType<typeof carefulFacts>) {
  const closeHistory = ancestors(facts.closed, facts.applied);
  const closing = packet.closing;
  const gate = closing && closeHistory.find((event) =>
    event.id === closing.gate && event.type === "gate" && event.data?.verdict === "advance");
  const history = gate ? ancestors(gate, facts.applied) : closeHistory;
  const approvals = new Set(history.filter((event) => event.type === "decision.made" &&
    event.by !== undefined && packet.owners.includes(event.by) && event.data?.kind === "approve" &&
    event.data.name === "approve-definition" && event.data.option === "approve" &&
    packet.definitionDigest && event.data.definition_digest === packet.definitionDigest &&
    packet.criteriaDigest && event.data.criteria_digest === packet.criteriaDigest).map(({ id }) => id));
  const pinRecords = history.filter((event) => event.type === "evidence.recorded" && event.data?.kind === "pin");
  const bound = !!gate && !!closing?.evaluation && !!closing.builder && closing.testedCommit === packet.testedCommit;
  const pins = bound && closing.pins.length > 0 && closing.pins.every((digest) =>
    packet.pins.some((pin) => pin.digest === digest && !!pin.writer && pin.writer !== closing.builder &&
      approvals.has(pin.definitionApproval) && pin.definitionDigest === packet.definitionDigest &&
      pinRecords.some((record) => record.data?.pin === pin.id && record.data.digest === digest)));
  const judge = packet.judgment;
  const reviewed = bound && !!judge?.id && judge.id === closing.judge && judge.accepted && judge.readOnly &&
    !!judge.actor && judge.actor !== closing.builder && judge.evaluation === closing.evaluation &&
    judge.testedCommit === closing.testedCommit;
  return { approved: approvals.size > 0, pins, reviewed };
}

export function carefulConditions(packet: PacketOutcomeInput): [boolean, boolean, boolean, boolean] {
  const facts = carefulFacts(packet);
  const evidence = carefulEvidence(packet, facts);
  return [facts.clean, evidence.approved, evidence.pins, evidence.reviewed];
}

function carefulOutcome(packet: PacketOutcomeInput): WorkOutcome | null {
  const facts = carefulFacts(packet);
  const { created, closed, lane, endpoint } = facts;
  const closing = packet.closing;
  if (!facts.clean || !created?.time || !closed?.time || !closing ||
      (lane !== "careful" && lane !== "deep") || (endpoint !== "checked" && endpoint !== "integrated")) return null;
  const evidence = carefulEvidence(packet, facts);
  if (!evidence.approved || !evidence.pins || !evidence.reviewed) return null;
  return {
    work: packet.work, pr: packet.pr ?? null, lane, created_at: created.time, verified_at: closed.time, endpoint,
    claims: { all_satisfied: true, unsatisfied: [] }, evaluation_id: closing.evaluation,
    tested_commit: closing.testedCommit, signed: closing.signed,
  };
}

export function projectOutcomes(works: readonly (readonly Event[])[], packets: readonly PacketOutcomeInput[]): WorkOutcome[] {
  return [...works.map(quickOutcome), ...packets.map(carefulOutcome)].filter((row): row is WorkOutcome => row !== null)
    .sort((a, b) => a.work < b.work ? -1 : a.work > b.work ? 1 : 0);
}
