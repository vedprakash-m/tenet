import { nativeWorkType, type CarefulAuthors } from "./attribution.js";
import path from "node:path";
import { parseDocument } from "yaml";
import { catFileBatch, git } from "../core/git.js";
import { jcs, sha256 } from "../core/hash.js";
import { validate } from "../core/schema.js";
import { reduce } from "../kernel/reduce.js";
import { subject } from "../kernel/subjects.js";
import { parseDoc } from "../specs/parse.js";
import { itemResults, type DeclaredTags, type parseAcceptance, type TestReport } from "../reports/index.js";
import type { Board, Event, ProofCard } from "../types/generated.js";
import { APPROVE_DEFINITION, definitionChoices } from "./approval.js";
import { decisionRecordFilter, makeRequest, sameLogin, type DecisionRequestInput } from "./decisions.js";
import type { WorkflowRun } from "./forge.js";
import { policyDigestAt } from "./policy-digest.js";
import { authorshipFacts, mayAnswer, type Authorship } from "./definition-answers.js";
import { attributedStrength, storedDecisionValid } from "./person-present.js";
import { promoteContinuingPromises } from "./promise-records.js";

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
  /** Present when the merged change carries one careful packet; `touchesPacket` alone then does not refuse it. */
  careful?: Careful;
};

function schemaFailure(detail: string): never {
  throw Object.assign(new Error(`TN-SCHEMA: ${detail}`), { code: "TN-SCHEMA" });
}

function parseYaml(text: string): unknown {
  try { return parseDocument(text, { uniqueKeys: true }).toJS({ maxAliasCount: 100 }); }
  catch { return null; }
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
  const { card, run, pull, touchesPacket, unavailable, level, existingEvents, now, careful } = input;
  const lane = careful ? "careful" : "quick";
  if (careful && level !== "observe" && level !== "protect") return null;
  if (touchesPacket && !careful || unavailable || card.tests.report !== "ok" || !card.tests.total ||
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
    if (replay.state.lane !== lane || typeof replay.state.title !== "string") schemaFailure(work + " creation");
  } else {
    const opened = Date.parse(pull.createdAt);
    if (!pull.title.trim() || !Number.isFinite(opened) || opened > merged) return null;
    events.push(outcomeEvent({
      type: "work.created", work, prev: [], time: eventTime(new Date(opened)),
      by: "tenet-recorder", data: { station: "intake", lane, title: pull.title },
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
  const reasons = careful ? carefulReasons(input, careful) : reasonsFor(input, merged);
  const data = {
    station: "close", endpoint: reasons.length ? "implemented-unverified" : "integrated",
    claims: { all_satisfied: reasons.length === 0, unsatisfied: reasons },
    evaluation_id: card.evaluation_id, tested_commit: card.tested.commit, pr: pull.number,
    signed: !careful && (level === "verify" || level === "assure") && card.signed === true,
    ...(careful ? { "x-careful": careful.data } : {}),
  };
  const promises = promoteContinuingPromises(history, { work, time, data }, reasons.length === 0);
  events.push(outcomeEvent({
    type: "work.closed", work, prev, time, by: "tenet-recorder",
    data: { ...data, ...(promises.length ? { "x-continuing-promises": promises } : {}) },
  }));
  return { events };
}

// --- Careful changes (CI: verified outcomes, "Careful and deep changes"; CP-0073) ---

type Stored = Record<string, unknown>;
export type CarefulData = {
  packet: string;
  approval_ref?: { request_id: string; decision_key: string };
  definition_digest?: string; criteria_digest?: string;
  pin_event?: string; pin_id?: string; pin_digest?: string;
  writer_result_event?: string; builder_result_event?: string; judge_result_event?: string;
  passed_cases?: string[]; self_accepted?: boolean;
  shared_roles?: Array<{ actor: string; roles: string[] }>;
  baseline_source?: "recorded-local";
};
/** What the recorder established about one careful change: the failed claim codes and the fields for `x-careful`. */
export type Careful = {
  reasons: string[]; data: CarefulData;
  /** The approved acceptance items, each of which must pass in this evaluation. */
  items: Array<{ id: string; text: string }>;
  /** Who did the work, by definition, for attribution (CP-0037). */
  authors?: CarefulAuthors;
  /** The pinned test files and every case they must prove, matched against this evaluation's reports. */
  pinned: { cases: string[]; files: string[] } | null;
};

export type CarefulInput = {
  /** A checkout of the merge commit. */
  cwd: string; merge: string; mergedAt: string;
  /** The forge's head and base of the pull request. */
  head: string; base: string;
  pr: number; repository: string; records: string;
  /** The target policy's level. */
  level?: string | undefined;
  /** Who wrote the change. The committers are asked for only when a delegated answer is there; unknown is nobody's. */
  author?: string | undefined;
  bots?: ReadonlyArray<{ forge_accounts?: readonly string[] }> | undefined;
  committers?: (() => Promise<readonly string[] | undefined>) | undefined;
  /** The policy's requirement ID prefix. */
  prefix: string;
  owners: ReadonlyArray<{ id: string; forge_accounts?: readonly string[] }>;
  /** The decision and observation files of this pull request in the shared records. */
  shared: Readonly<Record<string, string>>;
  /** Digests of the read-only judge cards the base policy's locked kit permits. */
  judgeCards: readonly string[];
};

const ROLES = ["test-writer", "builder", "judge"] as const;
type Role = (typeof ROLES)[number];

const object = (value: unknown): Stored =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as Stored : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const digestOf = (bytes: string | Buffer) => "sha256:" + sha256(bytes);
/** Outputs are `{path, digest}` objects; any other form says nothing. Returned as sorted `path@digest` keys. */
function outputs(value: unknown): string[] | null {
  const found = list(value).map((entry) => {
    const { path: name, digest } = object(entry);
    return typeof name === "string" && name && typeof digest === "string" && /^sha256:[a-f0-9]{64}$/.test(digest)
      ? `${name}@${digest}` : "";
  });
  return found.length && found.every(Boolean) ? found.sort() : null;
}
const same = (left: unknown, right: unknown) => jcs(left ?? null) === jcs(right ?? null);

/** The one event that no other matching event is older than by ancestry, or null when there is none or more than one. */
function newest(events: readonly Event[], wanted: readonly Event[]): Event | null {
  const byId = new Map(events.map((event) => [event.id, event]));
  const older = new Set<string>();
  for (const event of wanted) {
    const queue = [...event.prev];
    const seen = new Set<string>();
    while (queue.length) {
      const id = queue.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      older.add(id);
      queue.push(...byId.get(id)?.prev ?? []);
    }
  }
  const last = wanted.filter((event) => !older.has(event.id));
  return last.length === 1 ? last[0]! : null;
}

/** `shownAt` holds the pull request head of every presentation of the approved request. */
type Approval = { actor: string; request_id: string; decision_key: string; self_accepted: boolean; shownAt: string[] };

/**
 * At `assure` a kept approval stands only while none of the approver's accounts has written the change or is a bot.
 * Committers that cannot be read leave nobody to stand for it. Below `assure` the approval stands as it was kept.
 */
async function stillIndependent(input: CarefulInput, actor: string): Promise<boolean> {
  if (input.level !== "assure") return true;
  const committers = await input.committers?.().catch(() => undefined);
  const accounts = input.owners.find(({ id }) => id === actor)?.forge_accounts ?? [];
  if (!input.author || !committers || !accounts.length) return false;
  const writers = [input.author, ...committers, ...(input.bots ?? []).flatMap((bot) => bot.forge_accounts ?? [])];
  return !accounts.some((account) => writers.some((writer) => sameLogin(account, writer)));
}

/** The approval in force at the merge: every applicable answer by then approves, and their order is known. */
function approvalAt(input: CarefulInput, packet: string, definition: string, criteria: string,
  authorship: Authorship, policyDigest: string | undefined): Approval | null {
  const parsed = Object.entries(input.shared).map(([name, text]): [string, Stored] => {
    try { return [name, object(JSON.parse(text))]; } catch { return [name, {}]; }
  });
  const work = `pr-${input.pr}`;
  const ours = (value: Stored) => String(value.repository).toLowerCase() === input.repository.toLowerCase();
  const owners = new Set(input.owners.map(({ id }) => id));
  const requests = new Map(parsed.filter(([name, value]) => {
    if (!name.startsWith("decisions/requests/")) return false;
    const { request_id: id, ...rest } = value;
    try { if (makeRequest(rest as unknown as DecisionRequestInput).request_id !== id) return false; }
    catch { return false; }
    return value.decision_name === APPROVE_DEFINITION && value.decision_kind === "approve" && value.work === work &&
      ours(value) && value.target === packet && value.definition_digest === definition &&
      value.criteria_digest === criteria;
  }).map(([, value]) => [value.request_id, value]));
  const presentations = parsed.filter(([name, value]) => name.startsWith("decisions/presentations/") &&
    value.work === work && ours(value) && requests.get(value.request_id)?.evaluation_id === value.evaluation_id)
    .map(([, value]) => value);
  const shown = new Set(presentations.map((value) => value.request_id));
  const applies = (value: Stored, time: number | null) => {
    const request = requests.get(value.request_id);
    const strength = object(value.proof).strength;
    return !!request && shown.has(value.request_id) && value.name === APPROVE_DEFINITION && value.target === packet &&
      object(value.subject).digest === definition && value["x-criteria-digest"] === criteria &&
      value.evaluation_id === request.evaluation_id &&
      mayAnswer(parsed, input.repository.toLowerCase(), request, value, time, authorship, policyDigest) &&
      owners.has(String(value.actor)) && attributedStrength(strength, input.level) &&
      storedDecisionValid(parsed, value, { repository: input.repository, level: input.level });
  };
  const approves = (value: Stored) => value.kind === "approve" ||
    definitionChoices.find(({ id }) => id === value.choice_id)?.label === "approve";

  const files = new Map(parsed);
  const merged = Date.parse(input.mergedAt);
  const answers: Array<{ key: string; decision: Stored; time: number; filed: boolean }> = [];
  const observed = new Set<string>();
  const active = decisionRecordFilter(parsed, input.repository);
  for (const [name, value] of parsed) {
    const key = /^observations\/pr-\d+\/([a-f0-9]{64})\.json$/.exec(name)?.[1];
    if (!key || !name.startsWith(`observations/${work}/`)) continue;
    const data = object(value.data);
    const observation = object(data.observation);
    const repository = data.repository ?? observation.repository;
    if (typeof repository !== "string" || repository.toLowerCase() !== input.repository.toLowerCase()) continue;
    observed.add(key);
    if (!active(key, data)) continue;
    const filed = files.get(`decisions/${key}.json`);
    const decision = filed ?? object(data.candidate);
    const time = Date.parse(String(observation.created_at));
    if (!applies(decision, time)) continue;
    answers.push({ key, decision, filed: !!filed, time });
  }
  for (const [name, decision] of parsed) {
    const key = /^decisions\/([a-f0-9]{64})\.json$/.exec(name)?.[1];
    if (key && !observed.has(key) && applies(decision, null)) answers.push({ key, decision, filed: true, time: NaN });
  }
  // An answer of unknown time cannot be placed after the merge, so it counts against the approval.
  const effective = answers.filter(({ time }) => !(time > merged));
  if (!effective.length || effective.some(({ decision }) => !approves(decision))) return null;
  if (effective.length > 1 && (effective.some(({ time }) => !Number.isFinite(time)) ||
      new Set(effective.map(({ time }) => time)).size !== effective.length)) return null;
  const chosen = effective.filter(({ filed }) => filed).sort((a, b) => a.time - b.time).at(-1);
  if (!chosen || !Number.isFinite(chosen.time)) return null;
  return { actor: String(chosen.decision.actor), request_id: String(chosen.decision.request_id), decision_key: chosen.key,
    self_accepted: object(chosen.decision.proof).self_accepted === true,
    shownAt: presentations.filter((value) => value.request_id === chosen.decision.request_id)
      .map((value) => String(value.commit ?? "")) };
}

/**
 * The referenced sections at one revision, as `section → digest`, or null when an ID or a link does not resolve.
 * Referenced sections are those holding the criteria's `implements` IDs and those the definition links to.
 */
async function referenced(
  run: (...args: string[]) => Promise<string>, revision: string,
  input: { records: string; folder: string; prefix: string; implements: string[]; definition: string },
): Promise<string | null> {
  const names = (await run("ls-tree", "-r", "--name-only", "-z", revision)).split("\0").filter(Boolean);
  const tracked = new Set(names);
  const docs = new Map<string, ReturnType<typeof parseDoc>>();
  const under = input.records === "." ? "" : `${input.records}/`;
  for (const name of names.filter((entry) => entry.startsWith(under) && entry.endsWith(".md"))) {
    const doc = parseDoc(name, await run("show", `${revision}:${name}`), { prefix: input.prefix });
    const level = object(object(doc.front).tenet).level;
    if (level === "L0" || level === "L1" || level === "L2") docs.set(name, doc);
  }
  const found = new Map<string, string>();
  const take = (name: string, section: ReturnType<typeof parseDoc>["sections"][number]) =>
    found.set(`${name}#${section.slug}`, section.digest);
  for (const id of input.implements) {
    let held = false;
    for (const [name, doc] of docs) {
      for (const section of doc.sections) {
        if (section.state !== "blessed" ||
            ![...section.requirements, ...section.vision_items].some((item) => item.id === id)) continue;
        take(name, section);
        held = true;
      }
    }
    if (!held) return null;
  }
  // Inline links and reference definitions; an address with a scheme is not a document of this project.
  const links = [...input.definition.matchAll(/\]\(\s*<?([^)\s>]+)|^\s{0,3}\[[^\]]+\]:\s*<?([^\s>]+)/gm)]
    .map((match) => (match[1] ?? match[2])!).filter((link) => !/^[a-z][a-z0-9+.-]*:/i.test(link));
  for (const link of links) {
    const [target = "", anchor] = link.split("#", 2);
    let decoded: string;
    try { decoded = decodeURIComponent(target); } catch { return null; }
    const name = decoded ? path.posix.join(input.folder, decoded) : `${input.folder}/definition.md`;
    if (!tracked.has(name) && !names.some((entry) => entry.startsWith(name.replace(/\/?$/, "/")))) return null;
    const doc = docs.get(name);
    if (!doc) continue;
    const sections = anchor === undefined ? doc.sections : doc.sections.filter((section) => section.slug === anchor);
    if (!sections.length) return null;
    for (const section of sections) take(name, section);
  }
  return jcs([...found].sort(([left], [right]) => left < right ? -1 : 1));
}

/**
 * Reads the one careful packet of a merged change from the merge tree and checks its records. Returns null when the
 * change has no single eligible packet, or the reason code when its history cannot be replayed.
 */
export async function readCareful(input: CarefulInput): Promise<Careful | { ineligible: string } | null> {
  const local = { cwd: input.cwd, env: { GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" } };
  const run = (...args: string[]) => git(args, local);
  const records = path.posix.normalize(input.records.replaceAll("\\", "/")).replace(/\/$/, "");
  const root = records === "." ? "packets/" : `${records}/packets/`;
  const changed = (await run("--literal-pathspecs", "diff", "--name-only", "--no-renames", "-z",
    input.base, input.merge, "--", root)).split("\0").filter(Boolean);
  if (!changed.length) return null;
  const folders = [...new Set(changed.map((name) => name.slice(root.length).split("/")[0]!))];
  if (folders.length !== 1) return { ineligible: "careful-packet-ineligible" };
  const folder = root + folders[0]!;
  const show = (name: string) => run("show", `${input.merge}:${folder}/${name}`);
  const files = (await run("--literal-pathspecs", "ls-tree", "-r", "--name-only", "-z", input.merge, "--", folder + "/"))
    .split("\0").filter(Boolean).map((name) => name.slice(folder.length + 1));
  const packetText = await show("packet.yaml").catch(() => "");
  const packet = object(parseYaml(packetText));
  if (typeof packet.id !== "string" || packet.lane !== "careful" ||
      packet["x-legacy-packet"] !== undefined) return { ineligible: "careful-packet-ineligible" };
  const work = packet.id;

  const events: Event[] = [];
  for (const name of files.filter((entry) => entry.startsWith("events/") && entry.endsWith(".json"))) {
    let event: unknown;
    try { event = JSON.parse(await show(name)); } catch { return { ineligible: "careful-packet-history-invalid" }; }
    if (!validate("event", event).ok || (event as Event).work !== work || name !== `events/${(event as Event).id}.json`) {
      return { ineligible: "careful-packet-history-invalid" };
    }
    // Imported work carries its legacy snapshot; only native packets are eligible.
    if (object((event as Event).data)["x-legacy-packet"] !== undefined) return { ineligible: "careful-packet-ineligible" };
    events.push(event as Event);
  }
  if (events.length) {
    const replay = reduce(events, {}, eventTime(new Date(input.mergedAt)), { work });
    if (replay.held.length || replay.conflicts.length || !replay.state) {
      return { ineligible: "careful-packet-history-invalid" };
    }
  }

  const reasons: string[] = [];
  const data: CarefulData = { packet: work };
  const fail = (code: string) => { if (!reasons.includes(code)) reasons.push(code); };
  const result: Careful = { reasons, data, items: [], pinned: null };

  const definitionBytes = await show("definition.md").catch(() => null);
  const criteriaBytes = await show("criteria.json").catch(() => null);
  let criteria: Stored = {};
  try { criteria = object(JSON.parse(criteriaBytes ?? "")); } catch { /* reported as malformed */ }
  const acceptance = list(criteria.acceptance).map(object);
  const ids = acceptance.map((entry) => String(entry.id));
  if (criteriaBytes === null || !validate("criteria", criteria).ok || criteria.work !== work ||
      new Set(ids).size !== ids.length) fail("criteria-malformed");
  if (!acceptance.length) fail("criteria-no-acceptance");
  result.items = acceptance.map((entry) => ({ id: String(entry.id), text: String(entry.text ?? "") }));
  const cases = acceptance.filter((entry) => list(entry.methods).includes("test")).map((entry) => String(entry.id)).sort();
  if (criteriaBytes !== null) data.criteria_digest = digestOf(Buffer.from(criteriaBytes));
  if (definitionBytes !== null) data.definition_digest = digestOf(Buffer.from(definitionBytes));

  const authorship = await authorshipFacts(Object.entries(input.shared).flatMap(([name, text]): Array<[string, Stored]> => {
    try { return [[name, object(JSON.parse(text))]]; } catch { return []; }
  }), { owners: input.owners, bots: input.bots ?? [], author: input.author, committers: input.committers });
  const kept = data.definition_digest && data.criteria_digest
    ? approvalAt(input, work, data.definition_digest, data.criteria_digest, authorship,
      await policyDigestAt(input.cwd, input.base)) : null;
  const approval = kept && await stillIndependent(input, kept.actor) ? kept : null;
  let unchanged = !!approval?.shownAt.length;
  if (unchanged) {
    const wanted = {
      records, folder, prefix: input.prefix, implements: list(criteria.implements).map(String), definition: definitionBytes!,
    };
    const merged = await referenced(run, input.merge, wanted);
    for (const commit of approval!.shownAt) {
      // "At approval" is the pull request head the Owner was shown; one that cannot be read proves nothing.
      const shown = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)
        ? await referenced(run, commit, wanted).catch(() => null) : null;
      unchanged &&= merged !== null && shown === merged;
    }
  }
  if (!unchanged) fail("definition-approval-unproven");
  if (approval) {
    data.approval_ref = { request_id: approval.request_id, decision_key: approval.decision_key };
    data.self_accepted = approval.self_accepted;
  }

  const results = {} as Record<Role, Event | null>;
  for (const role of ROLES) {
    const latest = newest(events, events.filter((event) => event.type === "evidence.recorded" && event.data?.role === role &&
      (event.data.kind === "careful-result" || event.data.kind === "careful-result-void")));
    results[role] = latest?.data?.kind === "careful-result" ? latest : null;
    if (!results[role]) fail("careful-result-unproven");
  }
  const writer = object(results["test-writer"]?.data);
  const builder = object(results.builder?.data);
  const judge = object(results.judge?.data);
  if (results["test-writer"]) data.writer_result_event = results["test-writer"].id;
  if (results.builder) data.builder_result_event = results.builder.id;
  if (results.judge) data.judge_result_event = results.judge.id;

  const pinEvent = newest(events, events.filter((event) => event.type === "evidence.recorded" && event.data?.kind === "pin"));
  let pin: Stored = {};
  if (pinEvent && /^[a-f0-9]{64}$/.test(String(pinEvent.data?.pin))) {
    try { pin = object(JSON.parse(await show(`pins/${String(pinEvent.data?.pin)}.json`))); } catch { /* invalid */ }
  }
  const { digest: recorded, ...unsigned } = pin;
  const tests = list(pin.tests).map(object);
  const pinnedOutputs = tests.map((test) => `${String(test.path)}@${String(test.digest)}`).sort();
  let current = !!pinEvent && recorded === digestOf(jcs(unsigned)) && recorded === pinEvent.data?.digest &&
    pin.id === pinEvent.data?.pin && pin.work === work && !!approval && pin.definition_approval === approval.request_id &&
    pin.definition_digest === data.definition_digest && pin.assignment_digest === writer.assignment_digest &&
    cases.length > 0 && same(pin.cases, cases) && tests.length > 0 &&
    same(pinnedOutputs, outputs(writer.outputs)) && same([...list(writer.cases)].sort(), cases);
  const blob = async (name: string) => catFileBatch(input.merge, [name], { ...local, allowMissing: true })
    .then((files) => { const bytes = files.get(name); return bytes ? digestOf(bytes) : null; }, () => null);
  if (current) {
    for (const test of tests) current &&= await blob(String(test.path)) === test.digest;
  }
  if (!current) fail("current-pin-invalid");
  else {
    data.pin_event = pinEvent!.id;
    data.pin_id = String(pin.id);
    data.pin_digest = String(pin.digest);
    result.pinned = { cases, files: tests.map((test) => String(test.path)) };
  }

  const written = outputs(builder.outputs);
  let builtChanged: boolean | null = written?.length ? false : null;
  for (const output of written ?? []) {
    const at = output.lastIndexOf("@");
    builtChanged ||= await blob(output.slice(0, at)) !== output.slice(at + 1);
  }
  result.authors = {
    ...(typeof builder.card_digest === "string" ? { builder_card: builder.card_digest } : {}),
    judged: !!results.judge, changed_after_result: builtChanged,
    work_type: nativeWorkType(packet),
  };

  const baseline = object(pin.baseline);
  const bases = (await run("merge-base", "--all", input.base, input.head).catch(() => "")).split("\n").filter(Boolean);
  const expected = bases.length === 1 ? await subject(bases[0]!, { records_dir: input.records }, { cwd: input.cwd }) : null;
  if (!expected || object(baseline.subject).kind !== "git-tree" || object(baseline.subject).digest !== expected.digest ||
      baseline.result !== "fail" || !cases.length || !same(String(baseline.failure_id).split(",").sort(), cases)) {
    fail("baseline-not-failed");
  } else data.baseline_source = "recorded-local";

  const roleData = [writer, builder, judge];
  if (roleData.every((entry) => entry.actor !== undefined)) {
    const actors = new Map<string, string[]>();
    for (const [index, entry] of roleData.entries()) {
      actors.set(String(entry.actor), [...actors.get(String(entry.actor)) ?? [], ROLES[index]!].sort());
    }
    data.shared_roles = [...actors].filter(([, roles]) => roles.length > 1)
      .map(([actor, roles]) => ({ actor, roles })).sort((a, b) => a.actor < b.actor ? -1 : 1);
  }
  if (ROLES.every((role) => results[role])) {
    const distinct = (key: string) => new Set(roleData.map((entry) => entry[key])).size === ROLES.length &&
      roleData.every((entry) => typeof entry[key] === "string");
    const names = (entry: Stored, key: string, event: Event | null) => !!event && entry[key] === event.id;
    const pinned = (entry: Stored) => entry.pin_event === pinEvent?.id && entry.pin_id === pin.id &&
      entry.pin_digest === pin.digest;
    const approved = (entry: Stored) => entry.definition_digest === data.definition_digest &&
      entry.criteria_digest === data.criteria_digest && !!approval && same(entry.approval_ref, data.approval_ref);
    const built = outputs(builder.outputs);
    let matches = !!built;
    for (const output of built ?? []) {
      const at = output.lastIndexOf("@");
      matches &&= await blob(output.slice(0, at)) === output.slice(at + 1);
    }
    if (!distinct("card_digest") || !distinct("assignment_digest") || !matches || !roleData.every(approved) ||
        !pinned(builder) || !pinned(judge) || !names(builder, "writer_result_event", results["test-writer"]) ||
        !names(judge, "writer_result_event", results["test-writer"]) ||
        !names(judge, "builder_result_event", results.builder)) fail("careful-role-binding-invalid");
    if (!input.judgeCards.includes(String(judge.card_digest))) fail("judge-card-not-read-only");
    const findings = list(judge.findings).map(object);
    const blocking = findings.filter((finding) => finding.blocking === true).length;
    if (!Array.isArray(judge.findings) || findings.some((finding) => typeof finding.blocking !== "boolean") ||
        judge.findings_digest !== digestOf(jcs(judge.findings)) || judge.verdict !== "accept" || blocking !== 0 ||
        judge.blocking_count !== 0) fail("judge-not-accepted");
    const commit = String(judge.judged_commit);
    const tree = String(judge.judged_tree);
    const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
    const read = oid.test(commit) ? await run("rev-parse", "--verify", `${commit}^{tree}`).then((v) => v.trim(), () => "") : "";
    const delta = read && read === tree ? await run("diff-tree", "-r", "--no-renames", "-z", tree, `${input.merge}^{tree}`)
      .catch(() => null) : null;
    if (delta === null) fail("judged-tree-unavailable");
    else {
      const parts = delta.split("\0").filter(Boolean);
      const receipt = `${folder}/events/${results.judge!.id}.json`;
      const only = parts.length === 0 || parts.length === 2 && parts[1] === receipt &&
        /^:000000 100644 [a-f0-9]+ [a-f0-9]+ A$/.test(parts[0]!);
      if (!only) fail("judged-tree-changed");
    }
  }
  return result;
}

/** Whether every pinned case passed in this evaluation, from tests declared in the pinned files. */
export function pinnedPasses(
  careful: Careful, reports: TestReport | TestReport[], declared: Pick<DeclaredTags, "acceptance">,
): { passed: string[]; failed: string[] } {
  const passed: string[] = [];
  const failed: string[] = [];
  for (const id of careful.pinned?.cases ?? []) {
    const own = { [id]: (declared.acceptance[id] ?? []).filter((tag) => careful.pinned!.files.includes(tag.file)) };
    const [item] = itemResults([{ id }], reports, { acceptance: own });
    (item?.result === "passed" && item.coverage === "confirmed" ? passed : failed).push(id);
  }
  return { passed, failed };
}

function carefulReasons({ card, checkFailedAfterPass, ruleModes }: OutcomeInput, careful: Careful): string[] {
  const reasons = [...careful.reasons];
  const results = new Map(card.items.map((item) => [item.id, item]));
  for (const { id } of careful.items) {
    const item = results.get(id);
    if ("sha256:" + card.acceptance_digest !== careful.data.criteria_digest || item?.result !== "passed") reasons.push(`item-not-passed:${id}`);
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

export type WorkOutcome = NonNullable<Board["work_outcomes"]>[number];

function projectOutcome(events: readonly Event[]): WorkOutcome | null {
  const created = events.find(({ type }) => type === "work.created");
  const closes = events.filter(({ type }) => type === "work.closed");
  const closed = closes[0];
  const title = created?.data?.title;
  const lane = created?.data?.lane;
  if (!created?.time || lane !== "quick" && lane !== "careful" || typeof title !== "string" || !title.trim() || !closed?.time ||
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
  const careful = object(data["x-careful"]);
  if (lane === "careful" && (data.signed !== false || typeof careful.packet !== "string")) return null;
  return {
    ...(lane === "careful" ? {
      packet: careful.packet as string,
      ...(typeof careful.self_accepted === "boolean" ? { self_accepted: careful.self_accepted } : {}),
      ...(Array.isArray(careful.shared_roles) ? { shared_roles: careful.shared_roles as NonNullable<CarefulData["shared_roles"]> } : {}),
      ...(careful.baseline_source === "recorded-local" ? { baseline_source: "recorded-local" as const } : {}),
    } : {}),
    work: created.work, pr, lane, title, created_at: created.time, verified_at: closed.time, endpoint,
    claims: { all_satisfied: claims.all_satisfied, unsatisfied: claims.unsatisfied },
    evaluation_id: data.evaluation_id, tested_commit: data.tested_commit, signed: data.signed,
  };
}

export function projectOutcomes(eventsByWork: ReadonlyMap<string, readonly Event[]>): WorkOutcome[] {
  return [...eventsByWork.values()].map(projectOutcome).filter((row): row is WorkOutcome => row !== null)
    .sort((a, b) => a.work < b.work ? -1 : a.work > b.work ? 1 : 0);
}
