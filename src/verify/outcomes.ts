import { jcs, sha256 } from "../core/hash.js";
import { validate } from "../core/schema.js";
import { reduce } from "../kernel/reduce.js";
import type { parseAcceptance } from "../reports/index.js";
import type { Board, Event, ProofCard } from "../types/generated.js";
import type { WorkflowRun } from "./forge.js";

export type OutcomeCard = Pick<ProofCard,
  "evaluation_id" | "acceptance_digest" | "protected" | "workflow_changed"
> & {
  tested: Pick<ProofCard["tested"], "commit">;
  items: Array<Pick<ProofCard["items"][number], "id" | "result" | "coverage">>;
  tests: Pick<ProofCard["tests"], "report" | "total" | "failed" | "failing">;
  weakening: Pick<ProofCard["weakening"], "found" | "not_checked">;
  rules: Array<Pick<ProofCard["rules"][number], "rule" | "mode" | "would_block">>;
  signed?: boolean;
};
export type OutcomePull = {
  number: number;
  title: string;
  createdAt: string;
  mergedAt: string;
  mergeCommit: string;
  lastEditedAt: string | null;
};
export type OutcomeInput = {
  card: OutcomeCard;
  run: Pick<WorkflowRun, "head" | "branch" | "default_branch" | "conclusion">;
  pull: OutcomePull;
  acceptance: ReturnType<typeof parseAcceptance>;
  touchesPacket: boolean;
  unavailable: boolean;
  checkFailedAfterPass: boolean;
  ruleModes: Readonly<Record<string, OutcomeCard["rules"][number]["mode"]>>;
  level: "observe" | "protect" | "verify" | "assure";
  existingEvents: readonly unknown[];
  now: Date;
};

function schemaFailure(detail: string): never {
  throw Object.assign(new Error(`TN-SCHEMA: ${detail}`), { code: "TN-SCHEMA" });
}

function eventTime(value: Date): string {
  return value.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function outcomeEvent(event: Omit<Event, "id"> & { time: string }): Event {
  // Use the event timestamp and stable, content-derived entropy for the ULID.
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const timestamp = BigInt(Date.parse(event.time)) << 80n;
  let bits = timestamp + BigInt("0x" + sha256(jcs(event)).slice(0, 20));
  let id = "";
  for (let digit = 0; digit < 26; digit += 1) {
    id = alphabet.charAt(Number(bits & 31n)) + id;
    bits >>= 5n;
  }
  const result = { ...event, id };
  if (!validate("event", result).ok) schemaFailure(event.work);
  return result;
}

function reasonsFor({ card, pull, acceptance, checkFailedAfterPass, ruleModes }: OutcomeInput, merged: number): string[] {
  const reasons: string[] = [];
  if (!acceptance.items.length) reasons.push("no-acceptance");
  if (acceptance.problems.length) reasons.push("acceptance-malformed");
  if (pull.lastEditedAt !== null) {
    const edited = Date.parse(pull.lastEditedAt);
    if (!Number.isFinite(edited)) reasons.push("edit-time-unknown");
    else if (edited > merged) reasons.push("edited-after-merge");
  }

  const results = new Map(card.items.map((item) => [item.id, item]));
  for (const { id } of acceptance.items) {
    const item = results.get(id);
    if (card.acceptance_digest !== acceptance.digest || item?.result !== "passed") reasons.push(`item-not-passed:${id}`);
    else if (item.coverage !== "confirmed") reasons.push(`coverage-not-confirmed:${id}`);
  }
  if (checkFailedAfterPass || card.tests.failed !== 0 || card.tests.failing.length) reasons.push("tests-failed");
  if (card.weakening.found) reasons.push("tests-weakened");
  if (card.weakening.not_checked.length) reasons.push("weakening-not-checked");
  if (card.protected.length) reasons.push("protected-changed");
  if (card.workflow_changed) reasons.push("workflow-changed");
  for (const rule of card.rules) {
    if (ruleModes[rule.rule] === "enforce" && rule.would_block) reasons.push(`rule-refused:${rule.rule}`);
  }
  return [...new Set(reasons)];
}

export function deriveOutcome(input: OutcomeInput): { events: Event[] } | null {
  const { card, run, pull, touchesPacket, unavailable, level, existingEvents, now } = input;
  if (touchesPacket || unavailable || card.tests.report !== "ok" || !card.tests.total ||
      run.conclusion !== "success" || !run.branch || run.branch !== run.default_branch ||
      pull.mergeCommit !== card.tested.commit || run.head !== card.tested.commit) return null;
  const merged = Date.parse(pull.mergedAt);
  if (!Number.isFinite(merged) || merged > now.getTime()) return null;
  const work = `pr-${pull.number}`;
  const existing: Event[] = [];
  for (const event of existingEvents) {
    if (!validate("event", event).ok) schemaFailure(work);
    const checked = event as Event;
    if (checked.work !== work) schemaFailure(work);
    existing.push(checked);
  }
  if (existing.some(({ type }) => type === "work.closed")) return null;

  const time = eventTime(now);
  const events: Event[] = [];
  const hasCreation = existing.some(({ type }) => type === "work.created");
  if (hasCreation) {
    const replay = reduce(existing, {}, time, { work });
    const finding = replay.findings[0];
    if (finding) throw Object.assign(new Error(`${finding.code}: ${finding.message}`), { code: finding.code });
    if (!replay.state || replay.held.length || replay.conflicts.length) return null;
    if (replay.state.lane !== "quick" || typeof replay.state.title !== "string") schemaFailure(work + " creation");
  } else {
    const opened = Date.parse(pull.createdAt);
    if (!pull.title.trim() || !Number.isFinite(opened) || opened > merged) return null;
    events.push(outcomeEvent({
      type: "work.created", work, prev: [], time: eventTime(new Date(opened)),
      by: "tenet-recorder", data: { station: "intake", lane: "quick", title: pull.title },
    }));
  }
  const history = [...existing, ...events];
  if (!hasCreation && existing.length) {
    const replay = reduce(history, {}, time, { work });
    const finding = replay.findings[0];
    if (finding) throw Object.assign(new Error(`${finding.code}: ${finding.message}`), { code: finding.code });
    if (replay.held.length || replay.conflicts.length) return null;
  }
  const precedes = new Set(history.flatMap(({ prev }) => prev));
  const prev = [...new Set(history.map(({ id }) => id).filter((id) => !precedes.has(id)))].sort();
  const reasons = reasonsFor(input, merged);
  events.push(outcomeEvent({
    type: "work.closed", work, prev, time, by: "tenet-recorder",
    data: {
      station: "close", endpoint: reasons.length ? "implemented-unverified" : "integrated",
      claims: { all_satisfied: reasons.length === 0, unsatisfied: reasons },
      evaluation_id: card.evaluation_id, tested_commit: card.tested.commit, pr: pull.number,
      signed: (level === "verify" || level === "assure") && card.signed === true,
    },
  }));
  return { events };
}

export type WorkOutcome = NonNullable<Board["work_outcomes"]>[number];

function quickOutcome(events: readonly Event[]): WorkOutcome | null {
  const created = events.find(({ type }) => type === "work.created");
  const closes = events.filter(({ type }) => type === "work.closed");
  const closed = closes[0];
  const title = created?.data?.title;
  if (!created?.time || created.data?.lane !== "quick" || typeof title !== "string" || !title.trim() || !closed?.time ||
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
    work: created.work, pr, lane: "quick", title, created_at: created.time, verified_at: closed.time, endpoint,
    claims: { all_satisfied: claims.all_satisfied, unsatisfied: claims.unsatisfied },
    evaluation_id: data.evaluation_id, tested_commit: data.tested_commit, signed: data.signed,
  };
}

export function projectOutcomes(eventsByWork: ReadonlyMap<string, readonly Event[]>): WorkOutcome[] {
  return [...eventsByWork.values()].map(quickOutcome).filter((row): row is WorkOutcome => row !== null)
    .sort((a, b) => a.work < b.work ? -1 : a.work > b.work ? 1 : 0);
}
