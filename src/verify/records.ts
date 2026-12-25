import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { catFileBatch, git, readBlobsById, readRawTree, writeRefFiles } from "../core/git.js";
import { jcs, sha256, ulid } from "../core/hash.js";
import { message } from "../core/messages.js";
import { validate } from "../core/schema.js";
import { eventFinding } from "../kernel/events.js";
import { reduce, type ReplayPack } from "../kernel/reduce.js";
import { decisionRecordFilter, decisionRevision, answerRecorderKey, decisionConsensus, parseDecisionReply, recordAnswer, sameLogin, type DecisionAnswer, type DecisionAnswerEvent, type DecisionPresentation, type DecisionRequest, type SignedDecision } from "./decisions.js";
import { acceptKeyDecision, keyChallengePaths, newKeyChallenge, storedDecisionValid } from "./person-present.js";
import { delegationActors, delegationNeeded, persistDelegationReply, type DelegationContext } from "./delegation-replies.js";
import type { Board, Decision, Event, ProofCard } from "../types/generated.js";
import type { VerificationBundle } from "./bundle.js";
import type { HealthObservation } from "./health-governance.js";
import { forgeFacts, lifecycleDestination, observationPath, observationRecord, staleLifecycleDelivery, type ForgeFacts, type ForgeObservation, type LifecycleDelivery, type ObservationReason } from "./forge.js";
import { promiseRecordFiles, type PromiseRecord } from "./promise-records.js";

import { attributeChange, attributionPath } from "./attribution.js";
import { deriveOutcome, projectOutcomes, type OutcomeInput } from "./outcomes.js";
export { keepPromiseObservation } from "./promise-records.js";

export const recordsRef = "refs/tenet/records";

export function reportRecorderStorageError(ref: string, operation: string, error: unknown): void {
  let detail = error instanceof Error ? error.message :
    error && typeof error === "object" && "message" in error && typeof error.message === "string" ? error.message : String(error);
  for (const variable of ["TENET_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN", "TENET_SIGNING_KEY"]) {
    for (const value of process.env[variable]?.split(/\r?\n|\\n/) ?? []) {
      if (value) detail = detail.replaceAll(value, "[redacted]");
    }
  }
  detail = detail
    .replace(/(https?:\/\/)[^\s/@]+@/gi, "$1[redacted]@")
    .replace(/\b((?:basic|bearer)\s+)\S+/gi, "$1[redacted]")
    .replace(/\b(?:gh[pousr]_|github_pat_)[\w]+/g, "[redacted]")
    .replace(/\p{Cc}/gu, (character) => character === "\n" ? "\n" : " ");
  for (const line of detail.slice(0, 4000).split("\n")) {
    if (line.trim()) process.stderr.write(`Tenet recorder ${ref} ${operation}: ${line.trim()}\n`);
  }
}
type Run = Pick<VerificationBundle["run"], "id" | "attempt">;
export type RecordEntry = {
  work: string;
  run: Run;
  startedAt: string;
  at: string;
  card: ProofCard;
  rules?: ProofCard["rules"];
  fullCard?: string;
  healthObservations?: HealthObservation[];
  healthDecisionKey?: string;
  outcome?: Omit<OutcomeInput, "card" | "existingEvents"> & {
    signed: boolean;
    /** Accounts stay in memory: attribution keeps only their kind. */
    people?: { merger?: string | undefined; owners: string[]; bots: string[] };
  };
  promiseObservations?: PromiseRecord[];
};
export type RunLocator = Run & { startedAt: string; evaluation_id: string };
type Lines = Record<string, string>;
export type RecordsSnapshot = { tip: string | null; files: Lines };
export interface RecordsStore {
  read(paths: string[]): Promise<RecordsSnapshot>;
  readDirectory?(path: string): Promise<RecordsSnapshot>;
  write(snapshot: RecordsSnapshot, files: Lines, message: string): Promise<boolean>;
  readDecisions?(pr: number): Promise<RecordsSnapshot>;
  /** The filed answers, `decisions/<key>.json`, which `readDecisions` does not return. */
  readFiledDecisions?(): Promise<RecordsSnapshot>;
  readDelegations?(): Promise<RecordsSnapshot>;
  /** Every pull request's kept review deliveries, `observations/pr-<n>/<key>.json`, which `read` does not return. */
  readObservations?(): Promise<RecordsSnapshot>;
  readHealthObservations?(months: string[]): Promise<HealthObservation[]>;
}

function safeKey(value: string): string {
  if (!/^[A-Za-z0-9-]+$/.test(value)) throw new Error("invalid record key");
  return value;
}

function proofEntryKey(entry: RecordEntry): string {
  const suffix = entry.healthDecisionKey ? "-decision-" + safeKey(entry.healthDecisionKey) : "";
  return `proof/${safeKey(entry.work)}/${safeKey(entry.card.evaluation_id)}/${safeKey(entry.run.id)}-${entry.run.attempt}${suffix}.json`;
}

export function recordsFiles(
  entry: RecordEntry, snapshot: RecordsSnapshot, report: (error: unknown) => void = () => {},
): Lines {
  const prefix = `proof/${safeKey(entry.work)}/`;
  const id = safeKey(entry.card.evaluation_id);
  const key = proofEntryKey(entry);
  const latest = `${prefix}latest`;
  const month = `rules/${entry.at.slice(0, 7)}.jsonl`;
  const content = `${jcs(entry.card)}\n`;
  const existing = snapshot.files[key];
  if (existing !== undefined && existing !== content) throw new Error("record key already holds different content");
  const files: Lines = {};
  for (const observation of entry.promiseObservations ?? []) {
    try { Object.assign(files, promiseRecordFiles({ ...snapshot, files: { ...snapshot.files, ...files } }, [observation])); }
    catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "TN-SCHEMA" || code?.startsWith("TN-EV-")) report(error);
      else throw error;
    }
  }
  if (entry.outcome) {
    try { Object.assign(files, outcomeFiles(entry.card, entry.outcome, snapshot, report)); }
    catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "TN-SCHEMA" || code?.startsWith("TN-EV-")) report(error);
      else throw error;
    }
  }
  if (existing !== undefined) return files;
  files[key] = content;
  if (entry.fullCard && entry.card.overflow_ref === `${prefix}${id}/${safeKey(entry.run.id)}-${entry.run.attempt}-card.md`) {
    files[entry.card.overflow_ref] = entry.fullCard;
  }
  if (entry.healthObservations?.length) {
    const health = `health/observations/${entry.at.slice(0, 7)}.jsonl`;
    files[health] = (snapshot.files[health] ?? "") + entry.healthObservations.map((item) => jcs(item) + "\n").join("");
  }
  const previous = snapshot.files[latest];
  const last = previous ? readProofRecord(latest, Buffer.from(previous, "utf8")).data as RunLocator : undefined;
  if (!last || Date.parse(entry.startedAt) > Date.parse(last.startedAt) ||
    (Date.parse(entry.startedAt) === Date.parse(last.startedAt) && entry.run.id === last.id && entry.run.attempt > last.attempt)) {
    files[latest] = `${jcs({ ...entry.run, startedAt: entry.startedAt, evaluation_id: id })}\n`;
  }
  const outcomes = entry.rules ?? entry.card.rules;
  if (outcomes.length) {
    const lines = outcomes.map(({ rule, mode, would_block }) => jcs({
      evaluation_id: id, run: entry.run, pr: /^pr-[1-9]\d*$/.test(entry.work) ? Number(entry.work.slice(3)) : null,
      rule, mode, would_block, at: entry.at,
    }));
    files[month] = `${(snapshot.files[month] ?? "") + lines.join("\n")}\n`;
  }
  return files;
}

function streamEvents(snapshot: RecordsSnapshot, prefix: string): Event[] {
  return Object.entries(snapshot.files).flatMap(([name, contents]) => {
    if (!name.startsWith(prefix) || !/^[^/]+\.json$/.test(name.slice(prefix.length))) return [];
    let value: unknown;
    try { value = JSON.parse(contents); } catch { /* rejected below */ }
    const event = value as Event;
    if (!validate("event", value).ok || name !== prefix + event.id + ".json" || prefix !== `works/${event.work}/events/`) {
      throw Object.assign(new Error(`TN-SCHEMA: ${name}`), { code: "TN-SCHEMA" });
    }
    return [event];
  });
}

function outcomeFiles(
  card: ProofCard, outcome: NonNullable<RecordEntry["outcome"]>, snapshot: RecordsSnapshot,
  report: (error: unknown) => void,
): Lines {
  const work = `pr-${outcome.pull.number}`;
  const prefix = `works/${work}/events/`;
  const existingEvents = streamEvents(snapshot, prefix);
  const change = deriveOutcome({ ...outcome, card: { ...card, signed: outcome.signed }, existingEvents });
  if (!change && !existingEvents.some(({ type }) => type === "work.closed")) return {};
  const events = change?.events ?? [];
  const files: Lines = Object.fromEntries(events.map((event) => [`${prefix}${event.id}.json`, jcs(event) + "\n"]));
  const streams = new Map<string, Event[]>();
  const others = new Set(Object.keys(snapshot.files).flatMap((name) => {
    const match = /^works\/(pr-[1-9][0-9]*)\/events\/[^/]+\.json$/.exec(name);
    return match?.[1] && match[1] !== work ? [match[1]] : [];
  }));
  for (const id of others) {
    try { streams.set(id, streamEvents(snapshot, `works/${id}/events/`)); }
    catch (error) { report(error); }
  }
  streams.set(work, [...existingEvents, ...events]);

  const boardPath = "board/board.json";
  const previous = snapshot.files[boardPath];
  let board: unknown;
  if (previous === undefined) {
    board = {
      schema_version: 1, as_of: outcome.now.toISOString(),
      read: { main: card.tested.commit, branches: [], records: null },
      specs: [], pending_blessings: [], spec_debt: [],
    } satisfies Board;
  } else {
    try { board = JSON.parse(previous); } catch { /* rejected below */ }
  }
  if (!validate("board", board).ok) {
    report(Object.assign(new Error(`TN-SCHEMA: ${boardPath}`), { code: "TN-SCHEMA" }));
    return files;
  }
  const updated: Board = { ...board as Board, work_outcomes: projectOutcomes(streams) };
  if (!validate("board", updated).ok) {
    report(Object.assign(new Error(`TN-SCHEMA: ${boardPath}`), { code: "TN-SCHEMA" }));
    return files;
  }
  if (jcs(updated) !== jcs(board) || previous === undefined) files[boardPath] = jcs(updated) + "\n";
  return files;
}

/** The attribution record of a merged change whose close is kept, or nothing. Written once, never replaced. */
function attributionFiles(entry: RecordEntry, snapshot: RecordsSnapshot, files: Lines): Lines {
  const outcome = entry.outcome;
  const commit = entry.card.tested.commit;
  const name = attributionPath(commit);
  if (!outcome || snapshot.files[name] !== undefined) return {};
  const closed = streamEvents({ ...snapshot, files: { ...snapshot.files, ...files } }, `works/pr-${outcome.pull.number}/events/`)
    .find((event) => event.type === "work.closed" && event.data?.tested_commit === commit);
  if (!closed) return {};
  return { [name]: jcs(attributeChange({
    commit, work: outcome.careful?.data.packet ?? `pr-${outcome.pull.number}`,
    verified: closed.data?.endpoint === "integrated", careful: outcome.careful?.authors,
    merger: outcome.people?.merger, owners: outcome.people?.owners ?? [], bots: outcome.people?.bots ?? [],
  })) + "\n" };
}

export async function keepRecord(
  store: RecordsStore,
  entry: RecordEntry,
  wait: () => Promise<unknown> = () => delay(500 + Math.floor(Math.random() * 2501)),
): Promise<boolean> {
  const prefix = `proof/${safeKey(entry.work)}/`;
  const paths = [
    proofEntryKey(entry),
    `${prefix}latest`,
    `rules/${entry.at.slice(0, 7)}.jsonl`,
  ];
  if (entry.outcome) paths.push("works/", "board/board.json", attributionPath(entry.card.tested.commit));
  for (const { work, observation } of entry.promiseObservations ?? []) {
    paths.push(`promises/${safeKey(work)}/observations/${sha256(jcs([work, observation.id]))}.json`);
  }
  const reported = new Set<string>();
  const unattributed = (error: unknown) => reportRecorderStorageError(recordsRef, "attribution not kept", error);
  let attributed = true;
  if (entry.healthObservations?.length) paths.push(`health/observations/${entry.at.slice(0, 7)}.jsonl`);
  for (let retry = 0; retry <= 8; retry += 1) {
    const snapshot = await store.read(paths);
    const files = recordsFiles(entry, snapshot, (error) => {
      const detail = String(error);
      if (reported.has(detail)) return;
      reported.add(detail);
      reportRecorderStorageError(recordsRef, "outcome diagnostic", error);
    });
    // Attribution shares the write, and is left out of the last one: it must never cost the proof or the outcome.
    if (attributed && retry === 8 && entry.outcome) {
      attributed = false;
      unattributed(new Error("the records were not written with it"));
    }
    if (attributed) {
      try { Object.assign(files, attributionFiles(entry, snapshot, files)); }
      catch (error) { attributed = false; unattributed(error); }
    }
    if (!Object.keys(files).length) return true;
    if (await store.write(snapshot, files, `tenet: proof ${entry.card.evaluation_id}`)) return true;
    if (retry < 8) await wait();
  }
  return false;
}

export class GitRecords implements RecordsStore {
  constructor(private readonly cwd: string) {}


  private async tip(): Promise<string | null> {
    const options = { cwd: this.cwd };
    const listing = await git(["ls-remote", "origin", recordsRef], options);
    if (!listing.trim()) return null;
    const oid = listing.trim().split(/\s+/)[0] ?? "";
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid)) throw new Error("invalid records ref");
    await git(["fetch", "--no-tags", "--no-write-fetch-head", "origin", oid], options);
    return oid;
  }

  async readHealthObservations(months: string[]): Promise<HealthObservation[]> {
    const names = new Set(months.filter((month) => /^\d{4}-\d{2}$/.test(month)).map((month) => `health/observations/${month}.jsonl`));
    const tip = await this.tip();
    if (!tip || !names.size) return [];
    const options = { cwd: this.cwd };
    const paths = (await readRawTree(tip, options)).filter((entry) => entry.type === "blob" &&
      (names.has(entry.path.toString("utf8")) || /^observations\/pr-\d+\/.+\.json$/.test(entry.path.toString("utf8"))));
    const blobs = await readBlobsById(paths.map(({ oid }) => oid), options);
    const findings: HealthObservation[] = [];
    for (const entry of paths) {
      const raw = blobs.get(entry.oid);
      if (!raw) continue;
      const name = entry.path.toString("utf8");
      if (names.has(name)) {
        for (const line of raw.toString("utf8").split("\n").filter(Boolean)) {
          try { findings.push(JSON.parse(line) as HealthObservation); } catch { continue; }
        }
      } else {
        try {
          const event = JSON.parse(raw.toString("utf8"));
          const feedback = event.data?.observation;
          if (event.kind !== "decision-observation" || feedback?.kind !== "not-useful" || typeof feedback.finding_id !== "string") continue;
          const split = feedback.finding_id.lastIndexOf("/sha256:");
          if (split < 1 || !Number.isSafeInteger(event.data.pr) || typeof feedback.recorded_at !== "string") continue;
          findings.push({ work_id: `pr-${event.data.pr}`, indicator: feedback.finding_id.slice(0, split),
            fp_key: feedback.finding_id.slice(split + 1), surfaced_at: feedback.recorded_at, not_useful: true });
        } catch { continue; }
      }
    }
    return findings;
  }

  async readDecisions(pr: number): Promise<RecordsSnapshot> {
    if (!Number.isSafeInteger(pr) || pr < 1) throw new Error("invalid pull request number");
    const tip = await this.tip();
    if (!tip) return { tip: null, files: {} };
    const options = { cwd: this.cwd };
    const candidates = (await readRawTree(tip, options)).filter(({ path: filename, mode }) => {
      if (mode !== "100644" && mode !== "100755") return false;
      const value = filename.toString("utf8");
      return value.startsWith("observations/pr-" + pr + "/") || value.startsWith("decisions/requests/") ||
        value.startsWith("decisions/presentations/") || value.startsWith("decisions/delegations/") ||
        value.startsWith("decisions/challenges/") || value === "proof/pr-" + pr + "/latest";
    });
    const regular = candidates.filter(({ path: filename }) => !filename.toString("utf8").startsWith("decisions/delegations/"));
    const blobs = await readBlobsById(regular.map(({ oid }) => oid), options);
    const files = Object.fromEntries(regular.flatMap(({ oid, path: filename }) => {
      const bytes = blobs.get(oid);
      if (!bytes) throw new Error("missing pinned decision record");
      return [[filename.toString("utf8"), textDecoder.decode(bytes)]];
    }));
    const optional = candidates.filter(({ path: filename }) => filename.toString("utf8").startsWith("decisions/delegations/"));
    const delegationBlobs = await catFileBatch(tip, optional.map(({ path: filename }) => filename.toString("utf8")), { ...options, allowMissing: true });
    for (const [name, bytes] of delegationBlobs) {
      try { files[name] = textDecoder.decode(bytes); } catch { /* unreadable delegations grant nothing */ }
    }
    return { tip, files };
  }

  readFiledDecisions(): Promise<RecordsSnapshot> {
    return this.readNamed(/^decisions\/[a-f0-9]{64}\.json$/);
  }

  readDelegations(): Promise<RecordsSnapshot> {
    return this.readNamed(/^decisions\/delegations\/[a-f0-9]{64}\.json$/);
  }

  readObservations(): Promise<RecordsSnapshot> {
    return this.readNamed(/^observations\/pr-[1-9][0-9]*\/[a-f0-9]{64}\.json$/);
  }

  private async readNamed(names: RegExp): Promise<RecordsSnapshot> {
    const tip = await this.tip();
    if (!tip) return { tip: null, files: {} };
    const options = { cwd: this.cwd };
    const found = (await readRawTree(tip, options)).filter(({ path: filename, mode }) =>
      (mode === "100644" || mode === "100755") && names.test(filename.toString("latin1")));
    const blobs = await readBlobsById(found.map(({ oid }) => oid), options);
    return { tip, files: Object.fromEntries(found.map(({ oid, path: filename }) => {
      const bytes = blobs.get(oid);
      if (!bytes) throw new Error("missing pinned decision record");
      return [filename.toString("ascii"), textDecoder.decode(bytes)];
    })) };
  }

  async readForge(pr: number, observation: string): Promise<RecordsSnapshot> {
    if (!Number.isSafeInteger(pr) || pr < 1 || !new RegExp("^observations/pr-" + pr + "/[a-f0-9]{64}\\.json$").test(observation)) {
      throw new Error("invalid forge records path");
    }
    const tip = await this.tip();
    if (!tip) return { tip: null, files: {} };
    const options = { cwd: this.cwd };
    const stem = "works/pr-" + pr + "/events/";
    const paths = (await readRawTree(tip, options)).filter(({ path, mode }) => {
      if (mode !== "100644" && mode !== "100755") return false;
      const name = path.toString("latin1");
      return name === observation || (name.startsWith(stem) && /^[0-9A-Z]{26}\.json$/.test(name.slice(stem.length)));
    });
    const blobs = await readBlobsById(paths.map(({ oid }) => oid), options);
    return {
      tip,
      files: Object.fromEntries(paths.map(({ path, oid }) => {
        const bytes = blobs.get(oid);
        if (!bytes) throw new Error("missing pinned forge record");
        return [path.toString("ascii"), textDecoder.decode(bytes)];
      })),
    };
  }

  async read(paths: string[]): Promise<RecordsSnapshot> {
    const options = { cwd: this.cwd };
    const oid = await this.tip();
    if (!oid) return { tip: null, files: {} };
    const prefixes = paths.filter((name) => name.endsWith("/"));
    const exact = paths.filter((name) => !name.endsWith("/"));
    const unreadable: Lines = {};
    const eventFiles = new Set<string>();
    if (prefixes.length) {
      for (const entry of await readRawTree(oid, options)) {
        const name = entry.path.toString("utf8");
        if (prefixes.some((prefix) => name.startsWith(prefix)) &&
            (/^works\/pr-[1-9][0-9]*\/events\/[^/]+\.json$/.test(name) ||
             /^promises\/(?:pr-[1-9][0-9]*|CP-[0-9A-HJKMNP-TV-Z]{4,52})\/observations\/[a-f0-9]{64}\.json$/.test(name))) {
          if (entry.mode !== "100644" && entry.mode !== "100755") {
            if (name.startsWith("promises/")) continue;
            unreadable[name] = "";
            continue;
          }
          exact.push(name);
          eventFiles.add(name);
        }
      }
    }
    const blobs = await catFileBatch(oid, exact, { ...options, allowMissing: true });
    const files = { ...unreadable };
    for (const [key, bytes] of blobs) {
      try { files[key] = eventFiles.has(key) ? textDecoder.decode(bytes) : bytes.toString("utf8"); }
      catch { files[key] = ""; }
    }
    return { tip: oid, files };
  }

  async write(snapshot: RecordsSnapshot, files: Lines, description: string): Promise<boolean> {
    const cwd = this.cwd;
    const options = { cwd };
    const staging = `refs/tenet/staging/${randomUUID()}`;
    try {
      let base = snapshot.tip;
      if (!base) {
        const empty = (await git(["mktree"], { cwd, input: "" })).trim();
        base = (await git(["commit-tree", empty, "-m", "tenet: records root"], {
          cwd, env: {
            ...process.env, GIT_AUTHOR_NAME: "tenet-recorder", GIT_AUTHOR_EMAIL: "tenet-recorder@localhost",
            GIT_COMMITTER_NAME: "tenet-recorder", GIT_COMMITTER_EMAIL: "tenet-recorder@localhost",
          },
        })).trim();
      }
      await git(["update-ref", staging, base], options);
      // The leased parent already holds the unchanged blobs on origin.
      const commit = await writeRefFiles(staging, files, description, { ...options, preservePromised: true });
      try {
        await git(["push", `--force-with-lease=${recordsRef}:${snapshot.tip ?? ""}`, "origin", `${commit}:${recordsRef}`], options);
        return true;
      } catch (error) {
        reportRecorderStorageError(recordsRef, "push failed", error);
        return false;
      }
    } finally {
      await git(["update-ref", "-d", staging], options).catch(() => undefined);
    }
  }
}

type WireSchema = {
  $ref?: string;
  $defs?: Record<string, WireSchema>;
  properties?: Record<string, WireSchema>;
  items?: WireSchema;
  additionalProperties?: boolean;
  patternProperties?: Record<string, WireSchema>;
};
type WireObject = Record<string, unknown>;

const proofWire = JSON.parse(readFileSync(new URL("../../kit/schemas/proof-card.json", import.meta.url), "utf8")) as WireSchema;
const textDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const latestWire: WireSchema = {
  properties: { id: {}, attempt: {}, startedAt: {}, evaluation_id: {} },
  additionalProperties: false,
};
const ruleWire: WireSchema = {
  properties: {
    evaluation_id: {}, run: { properties: { id: {}, attempt: {} }, additionalProperties: false },
    pr: {}, rule: {}, mode: {}, would_block: {}, at: {},
  },
  additionalProperties: false,
};
const observationWire: WireSchema = {
  properties: {
    kind: {}, schema_version: {}, data: {
      properties: {
        reason: {}, forge: {
          properties: {
            repository: {}, pr: {}, action: {}, delivery: {}, attempt: {}, head_sha: {},
            resource_url: {}, recorded_at: {}, signed: {},
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
};

function object(value: unknown): WireObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("expected a record");
  return value as WireObject;
}

function project(value: unknown, shape: WireSchema, root: WireSchema, at: string, unknown: string[]): unknown {
  const ref = shape.$ref?.match(/^#\/\$defs\/([^/]+)$/)?.[1];
  const fields = ref ? root.$defs?.[ref] ?? shape : shape;
  if (Array.isArray(value) && fields.items) {
    return value.map((entry, index) => project(entry, fields.items ?? {}, root, at + "/" + index, unknown));
  }
  if (!value || typeof value !== "object" || Array.isArray(value) || !fields.properties) return value;
  const known: [string, unknown][] = [];
  for (const [key, entry] of Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)) {
    const pointer = at + "/" + key.replaceAll("~", "~0").replaceAll("/", "~1");
    const field = Object.hasOwn(fields.properties, key) ? fields.properties[key] : undefined;
    if (field) known.push([key, project(entry, field, root, pointer, unknown)]);
    else if (fields.additionalProperties === false) unknown.push(pointer);
    else known.push([key, entry]);
  }
  return Object.fromEntries(known);
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function timestamp(value: unknown): boolean {
  return nonempty(value) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value) && Number.isFinite(Date.parse(value));
}

function positive(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function checkRun(value: WireObject): boolean {
  return nonempty(value.id) && positive(value.attempt);
}

function checkRule(value: WireObject): boolean {
  return !("schema_version" in value) && nonempty(value.evaluation_id) && checkRun(object(value.run)) &&
    (value.pr === null || positive(value.pr)) && nonempty(value.rule) &&
    ["observe", "advise", "enforce"].includes(String(value.mode)) &&
    typeof value.would_block === "boolean" && timestamp(value.at);
}

function checkObservation(value: WireObject): boolean {
  const data = object(value.data);
  const forge = object(data.forge);
  return value.kind === "forge-observation" && value.schema_version === 1 &&
    ["no-work-stream", "stale-forge-event", "illegal-destination"].includes(String(data.reason)) &&
    nonempty(forge.repository) && positive(forge.pr) &&
    ["ready_for_review", "converted_to_draft", "closed"].includes(String(forge.action)) &&
    nonempty(forge.delivery) && positive(forge.attempt) &&
    typeof forge.head_sha === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(forge.head_sha) &&
    (forge.resource_url === undefined || nonempty(forge.resource_url)) && timestamp(forge.recorded_at) &&
    forge.signed === false;
}

export function readProofRecord(
  path: string,
  bytes: Uint8Array,
): { kind: "proof" | "latest" | "rule-log" | "forge-observation" | "decision-observation"; schema_version: 1 | null; data: unknown; unknown_fields: string[] } {
  try {
    const text = textDecoder.decode(bytes);
    const unknown_fields: string[] = [];
    if (/^rules\/\d{4}-(?:0[1-9]|1[0-2])\.jsonl$/.test(path)) {
      const lines = text.replace(/\r?\n$/, "").split(/\r?\n/);
      const data = text === "" ? [] : lines.map((line) => object(JSON.parse(line)));
      if (!data.every(checkRule)) throw new TypeError("invalid rule log");
      project(data, { items: ruleWire }, ruleWire, "", unknown_fields);
      return { kind: "rule-log", schema_version: null, data, unknown_fields };
    }
    const data = object(JSON.parse(text));
    if (/^proof\/[A-Za-z0-9-]+\/latest$/.test(path)) {
      if ("schema_version" in data || !checkRun(data) || !timestamp(data.startedAt) || !nonempty(data.evaluation_id)) {
        throw new TypeError("invalid latest locator");
      }
      project(data, latestWire, latestWire, "", unknown_fields);
      return { kind: "latest", schema_version: null, data, unknown_fields };
    }
    if (/^observations\/pr-[1-9]\d*\/[a-f0-9]{64}\.json$/.test(path)) {
      if (data.kind === "decision-observation" && data.schema_version === 1) {
        const payload = object(data.data);
        const observation = object(payload.observation);
        if (!path.startsWith("observations/pr-" + String(payload.pr) + "/") ||
            !nonempty(payload.repository) || !nonempty(observation.forge_source_id) || !timestamp(observation.created_at)) {
          throw new TypeError("invalid decision observation");
        }
        return { kind: "decision-observation", schema_version: 1, data: payload, unknown_fields };
      }
      if (!checkObservation(data) || data.data === undefined) throw new TypeError("invalid forge observation");
      const pr = object(object(data.data).forge).pr;
      if (!path.startsWith("observations/pr-" + String(pr) + "/")) throw new TypeError("observation has a different PR");
      project(data, observationWire, observationWire, "", unknown_fields);
      return { kind: "forge-observation", schema_version: 1, data: data.data, unknown_fields };
    }
    if (!/^proof\/[A-Za-z0-9-]+\/[A-Za-z0-9-]+\/[A-Za-z0-9-]+-\d+\.json$/.test(path) ||
      data.schema_version !== 1 || !validate("proof-card", project(data, proofWire, proofWire, "", unknown_fields)).ok) {
      throw new TypeError("invalid proof record");
    }
    return { kind: "proof", schema_version: 1, data, unknown_fields };
  } catch {
    throw eventFinding(path, "proof-record", "");
  }
}

export function observationFiles(
  snapshot: RecordsSnapshot,
  delivery: LifecycleDelivery,
  reason: ObservationReason,
  recordedAt: string,
): { observation: ForgeObservation; files: Lines } {
  const filename = observationPath(delivery);
  const existing = snapshot.files[filename];
  if (existing !== undefined) {
    const value = readProofRecord(filename, Buffer.from(existing, "utf8"));
    const observation: ForgeObservation = { kind: "forge-observation", schema_version: 1, data: value.data as ForgeObservation["data"] };
    return { observation, files: {} };
  }
  const observation = observationRecord(delivery, reason, recordedAt);
  return { observation, files: { [filename]: jcs(observation) + "\n" } };
}

export type LifecyclePack = ReplayPack & {
  stations: readonly (string | { id: string })[];
  legal_edges?: readonly (readonly [string, string])[];
  loop_backs?: readonly { from: string; to: string }[];
};
type LifecycleStore = Pick<RecordsStore, "write"> & {
  readForge(pr: number, observation: string): Promise<RecordsSnapshot>;
};
type LifecycleResult =
  | { recorded: true; event: Event }
  | { recorded: false; reason: ObservationReason; observation: ForgeObservation };
type LifecycleInput = {
  delivery: LifecycleDelivery;
  pack: LifecyclePack;
  store: LifecycleStore;
  now: () => Date;
  current?: { head_sha?: string; time?: string };
  eligibleResolveIds?: ReadonlySet<string> | readonly string[];
  waitForRetry?: () => Promise<unknown>;
};

function packAllows(pack: LifecyclePack, from: unknown, to: string): boolean {
  if (typeof from !== "string") return false;
  if (pack.legal_edges) return pack.legal_edges.some(([a, b]) => a === from && b === to);
  const stations = pack.stations.map((value) => typeof value === "string" ? value : value.id);
  const index = stations.indexOf(from);
  return (index !== -1 && stations[index + 1] === to) ||
    (pack.loop_backs?.some((edge) => edge.from === from && edge.to === to) ?? false);
}

function existingForgeEvents(snapshot: RecordsSnapshot, pr: number): Event[] {
  const prefix = "works/pr-" + pr + "/events/";
  return Object.entries(snapshot.files).filter(([filename]) => filename.startsWith(prefix)).map(([filename, bytes]) => {
    let raw: unknown;
    try {
      raw = JSON.parse(bytes);
    } catch {
      throw eventFinding(filename, "event", "");
    }
    if (!validate("event", raw).ok) throw eventFinding(filename, "event", "");
    return raw as Event;
  }).sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

function sameDelivery(event: Event, delivery: LifecycleDelivery): boolean {
  const raw = event.data?.forge;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const forge = raw as Partial<ForgeFacts>;
  return forge.repository === delivery.repository && forge.pr === delivery.pr && forge.action === delivery.action &&
    forge.head_sha === delivery.head_sha && event.time === delivery.at;
}

function newestForgeTime(events: readonly Event[]): string | undefined {
  return events.reduce<string | undefined>((latest, event) =>
    event.data?.forge && event.time && (latest === undefined || Date.parse(event.time) > Date.parse(latest)) ? event.time : latest, undefined);
}

function observationDecision(
  snapshot: RecordsSnapshot, delivery: LifecycleDelivery, reason: ObservationReason, at: string,
): { result: LifecycleResult; files: Record<string, string> } {
  const { observation, files } = observationFiles(snapshot, delivery, reason, at);
  return { result: { recorded: false, reason: observation.data.reason, observation }, files };
}

function lifecycleWrite(input: LifecycleInput, snapshot: RecordsSnapshot, recordedAt: string):
  { result: LifecycleResult; files: Record<string, string> } {
  const { delivery, pack } = input;
  const persisted = snapshot.files[observationPath(delivery)];
  if (persisted !== undefined) return observationDecision(snapshot, delivery, "no-work-stream", recordedAt);
  const events = existingForgeEvents(snapshot, delivery.pr);
  const repeated = events.find((event) => sameDelivery(event, delivery));
  if (repeated) return { result: { recorded: true, event: repeated }, files: {} };

  const times = [input.current?.time, newestForgeTime(events)].filter((value): value is string => value !== undefined);
  const newest = times.sort((left, right) => Date.parse(right) - Date.parse(left))[0];
  if (staleLifecycleDelivery(delivery, { ...input.current, ...(newest !== undefined ? { time: newest } : {}) })) {
    return observationDecision(snapshot, delivery, "stale-forge-event", recordedAt);
  }
  const work = events.find((event) => event.type === "work.created")?.work;
  if (!work) return observationDecision(snapshot, delivery, "no-work-stream", recordedAt);
  const replay = reduce(events, pack, delivery.at, { work,
    ...(input.eligibleResolveIds !== undefined ? { eligibleResolveIds: input.eligibleResolveIds } : {}) });
  if (!replay.state) return observationDecision(snapshot, delivery, "no-work-stream", recordedAt);

  const destination = lifecycleDestination(delivery);
  const sibling = events.find((event) => event.work === work && event.time === delivery.at && event.data?.forge &&
    (event.type === "work.moved" || event.type === "work.closed"));
  if (!sibling && destination !== null && !packAllows(pack, replay.justified_station, destination)) {
    return observationDecision(snapshot, delivery, "illegal-destination", recordedAt);
  }
  const live = new Set([...replay.applied, ...replay.conflicts.flat()]);
  const parentIds = new Set(events.filter((event) => event.work === work && live.has(event.id)).flatMap((event) => event.prev));
  const heads = [...live].filter((id) => !parentIds.has(id)).sort();
  const prev = sibling ? [...sibling.prev] : [...new Set([...heads, ...replay.conflicts.flat()])].sort();
  const data = {
    forge: forgeFacts(delivery, recordedAt),
    ...(delivery.action === "closed" ? { endpoint: delivery.merged === true ? "integrated" : null } : {}),
    ...(destination !== null ? { station: destination } : {}),
  };
  const event = {
    id: ulid(recordedAt), prev, type: delivery.action === "closed" ? "work.closed" : "work.moved",
    work, time: delivery.at, data, by: "tenet-recorder",
  };
  const path = "works/pr-" + delivery.pr + "/events/" + event.id + ".json";
  return { result: { recorded: true, event }, files: { [path]: jcs(event) + "\n" } };
}

export class ForgeRecordsNotKept extends Error {
  constructor() { super("results not kept"); }
}

export async function recordForgeEvent(input: LifecycleInput): Promise<LifecycleResult> {
  const { delivery, store } = input;
  const wait = input.waitForRetry ?? (() => delay(500 + Math.floor(Math.random() * 2501)));
  const recordedAt = input.now().toISOString().replace(/\.000Z$/, "Z");
  for (let retry = 0; retry <= 8; retry += 1) {
    const snapshot = await store.readForge(delivery.pr, observationPath(delivery));
    const change = lifecycleWrite(input, snapshot, recordedAt);
    if (!Object.keys(change.files).length || await store.write(snapshot, change.files, "tenet: forge pr-" + delivery.pr)) {
      return change.result;
    }
    if (retry < 8) await wait();
  }
  throw new ForgeRecordsNotKept();
}

type StoredDecisionObservation = {
  kind: "decision-observation";
  schema_version: 1;
  data: DecisionAnswer & { repository: string; pr: number; source_kind: DecisionAnswerEvent["kind"]; request_id?: string;
    candidate?: Decision; authorized_resolution?: true };
};

function decisionRecordPath(requestId: string): string {
  if (!/^sha256:[a-f0-9]{64}$/.test(requestId)) throw new Error("invalid decision request ID");
  return "decisions/requests/" + requestId + ".json";
}

export function decisionPresentationPath(presentation: DecisionPresentation): string {
  return "decisions/presentations/" + sha256(jcs(presentation)) + ".json";
}

function orderedImmutable(snapshot: RecordsSnapshot, wanted: Lines): Lines {
  return Object.fromEntries(Object.entries(wanted).filter(([filename, bytes]) => {
    const existing = snapshot.files[filename];
    if (existing !== undefined && existing !== bytes) throw new Error("immutable decision record differs: " + filename);
    return existing === undefined;
  }));
}

async function keepDecisionFiles(store: Pick<RecordsStore, "write">, read: () => Promise<RecordsSnapshot>,
  message: string, plan: (snapshot: RecordsSnapshot) => Lines, wait: () => Promise<unknown>,
  prepare?: (snapshot: RecordsSnapshot) => Promise<void>): Promise<boolean> {
  for (let retry = 0; retry <= 8; retry += 1) {
    const snapshot = await read();
    if (prepare) await prepare(snapshot);
    const changes = plan(snapshot);
    if (Object.keys(changes).length === 0 || await store.write(snapshot, changes, message)) return true;
    if (retry < 8) await wait();
  }
  return false;
}

function decisionRetry() { return delay(500 + Math.floor(Math.random() * 2501)); }

export async function retainDecisionRequest(store: RecordsStore, request: DecisionRequest,
  wait: () => Promise<unknown> = decisionRetry): Promise<boolean> {
  const filename = decisionRecordPath(request.request_id);
  return keepDecisionFiles(store, () => store.read([filename]), "tenet: decision request",
    (snapshot) => orderedImmutable(snapshot, { [filename]: jcs(request) + "\n" }), wait);
}

export async function retainDecisionPresentation(store: RecordsStore, request: DecisionRequest,
  presentation: DecisionPresentation, wait: () => Promise<unknown> = decisionRetry): Promise<boolean> {
  if (presentation.request_id !== request.request_id || presentation.repository !== request.repository ||
      presentation.work !== request.work || presentation.evaluation_id !== request.evaluation_id) return false;
  const filename = decisionPresentationPath(presentation);
  const requestPath = decisionRecordPath(request.request_id);
  const challenges = new Map(presentation.proof.minimum_strength === "person-present"
    ? request.allowed_actors.map((actor) => [keyChallengePaths(request, actor).issued, newKeyChallenge()]) : []);
  let hasRequest = false;
  const kept = await keepDecisionFiles(store, () => store.read([filename, requestPath, ...challenges.keys()]), "tenet: decision presentation",
    (snapshot) => {
      hasRequest = snapshot.files[requestPath] === jcs(request) + "\n";
      return hasRequest ? orderedImmutable(snapshot, { [filename]: jcs(presentation) + "\n",
        ...Object.fromEntries([...challenges].filter(([name]) => snapshot.files[name] === undefined)) }) : {};
    }, wait);
  return hasRequest && kept;
}

export type DecisionStore = Pick<RecordsStore, "write"> & {
  readDecisions(pr: number): Promise<RecordsSnapshot>;
  readDelegations?(): Promise<RecordsSnapshot>;
};

async function signedReply(request: DecisionRequest, presentation: DecisionPresentation, event: DecisionAnswerEvent,
  signature: string, snapshot: RecordsSnapshot, changes: Lines, facts: { committers?: readonly string[] | null | undefined; bots?: readonly string[] | null | undefined }): Promise<SignedDecision | null> {
  const actor = presentation.proof.owners.find((owner) => request.allowed_actors.includes(owner.id) &&
    owner.forge_accounts.some((account) => sameLogin(account, event.actor_login)));
  if (!actor) return null;
  const issued = keyChallengePaths(request, actor.id).issued;
  let challenge: string | undefined;
  try {
    const value = JSON.parse(snapshot.files[issued] ?? "") as { challenge?: unknown };
    if (typeof value.challenge === "string") challenge = value.challenge;
  } catch { return null; }
  if (!challenge) return null;
  const adapter = {
    read: async (paths: string[]) => ({ tip: snapshot.tip, files: Object.fromEntries(paths.flatMap((name) =>
      snapshot.files[name] === undefined ? [] : [[name, snapshot.files[name]]])) }),
    write: async (_snapshot: RecordsSnapshot, files: Lines) => { Object.assign(changes, files); return true; },
  };
  for (const choice of request.choices) {
    const checked = await acceptKeyDecision(adapter, { request, choice_id: choice.id, actor_id: actor.id, signature,
      policy: { owners: presentation.proof.owners }, repository: event.repository, received_at: event.created_at,
      pr_author: presentation.proof.pr_author, committers: facts.committers === undefined ? presentation.proof.committers : facts.committers,
      bots: facts.bots === undefined ? presentation.proof.bots : facts.bots, level: presentation.proof.level }, async () => {});
    if (checked.accepted) return { payload: checked.payload, signature, challenge, received_at: event.created_at, choice_id: choice.id };
  }
  return null;
}

export async function persistDecisionAnswer(input: {
  pr: number; event: DecisionAnswerEvent; store: DecisionStore; current: {
    evaluation_id: string; commit: string;
  }; wait?: () => Promise<unknown>; delegation?: DelegationContext;
    committers?: readonly string[] | null; bots?: readonly string[] | null;
    /** The level the target branch asks for; a stored key claim is checked against it. */
    level?: string | undefined;
    /** `policyDigestAt` of the target commit, kept with a filed campaign approval. */
    policyDigest?: string | undefined;
}): Promise<{ kept: boolean; result: DecisionAnswer; filename: string }> {
  const { pr, event, store, current } = input;
  const stem = "observations/pr-" + pr + "/";
  if (!Number.isSafeInteger(pr) || pr < 1) throw new Error("invalid pull request number");
  const reply = event.kind === "issue_comment" ? parseDecisionReply(event.body) : null;
  if (reply?.kind === "delegate" || reply?.kind === "revoke") {
    return persistDelegationReply(store, event, reply, input.delegation, input.wait ?? decisionRetry);
  }
  const eventKey = sha256(jcs({
    repository: event.repository, source_id: event.source_id, kind: event.kind, content_digest: event.content_digest,
  }));
  const fallback = stem + eventKey + ".json";
  let filename = fallback;
  let result: DecisionAnswer;
  let committers: readonly string[] | undefined;
  let prepared: { request_id: string; signed: SignedDecision | null; changes: Lines } | undefined;
  const prepare = async (snapshot: RecordsSnapshot) => {
    prepared = undefined;
    const reply = event.kind === "issue_comment" ? parseDecisionReply(event.body) : null;
    if (reply?.kind !== "sign") return;
    const presentations = Object.entries(snapshot.files).filter(([name, raw]) => name.startsWith("decisions/presentations/"))
      .map(([, raw]) => JSON.parse(raw) as DecisionPresentation)
      .filter((item) => item.repository === event.repository && item.work === `pr-${pr}` &&
        item.evaluation_id === reply.evaluation_id && Date.parse(item.presented_at) <= Date.parse(event.created_at))
      .sort((left, right) => Date.parse(right.presented_at) - Date.parse(left.presented_at));
    // Several requests may wait on one evaluation: the signature itself says which one it answers.
    for (const presentation of presentations) {
      const raw = snapshot.files[decisionRecordPath(presentation.request_id)];
      if (!raw) continue;
      const request = JSON.parse(raw) as DecisionRequest;
      const changes: Lines = {};
      const signed = await signedReply(request, presentation, event, reply.signature, snapshot, changes,
        { committers: input.committers, bots: input.bots });
      if (signed || !prepared) prepared = { request_id: request.request_id, signed, changes };
      if (signed) break;
    }
  };
  const kept = await keepDecisionFiles(store, () => store.readDecisions(pr), "tenet: decision answer",
    (snapshot) => {
      const stored = Object.entries(snapshot.files).filter(([key]) => key.startsWith(stem)).map(([key, bytes]) =>
        [key, JSON.parse(bytes)] as [string, StoredDecisionObservation]).filter(([, record]) =>
        record.kind === "decision-observation" && record.data.repository === event.repository);
      const active = decisionRecordFilter(Object.entries(snapshot.files), event.repository);
      const original = stored.find(([, record]) => record.data.source_kind === event.kind &&
        record.data.observation.forge_source_id === event.source_id &&
        record.data.observation.content_digest === event.content_digest);
      if (original) {
        filename = original[0];
        const { decision, observation, findings, prompt_fresh_decision } = original[1].data;
        const valid = !decision || storedDecisionValid(Object.entries(snapshot.files), decision as unknown as Record<string, unknown>,
          { repository: event.repository, level: input.level, received_at: observation.created_at });
        result = { decision: !valid || event.kind === "pull_request_review" && !active(original[0], original[1].data) ? null : decision,
          observation, findings, ...(prompt_fresh_decision ? { prompt_fresh_decision } : {}) };
        return {};
      }
      const presentations = Object.entries(snapshot.files)
        .filter(([key]) => key.startsWith("decisions/presentations/"))
        .map(([, bytes]) => JSON.parse(bytes) as DecisionPresentation)
        .filter((value) => value.repository === event.repository && value.work === "pr-" + pr &&
          Date.parse(value.presented_at) <= Date.parse(event.created_at));
      const byRequest = new Map<string, DecisionPresentation>();
      for (const value of presentations) {
        const existing = byRequest.get(value.request_id);
        if (!existing || Date.parse(value.presented_at) > Date.parse(existing.presented_at)) byRequest.set(value.request_id, value);
      }
      const bindings = [...byRequest.values()].flatMap((presentation) => {
        const raw = snapshot.files[decisionRecordPath(presentation.request_id)];
        if (!raw) return [];
        const request = JSON.parse(raw) as DecisionRequest;
        return [{ request, presentation }];
      });
      const latestPath = "proof/pr-" + pr + "/latest";
      const latest = snapshot.files[latestPath];
      const evaluation = latest ? object(readProofRecord(latestPath, Buffer.from(latest)).data).evaluation_id : current.evaluation_id;
      const currentEvaluation = typeof evaluation === "string" ? evaluation : "";
      const explicit = reply && "evaluation_id" in reply ? reply.evaluation_id : undefined;
      const matching = bindings.filter(({ request, presentation }) =>
        (explicit !== undefined ? presentation.evaluation_id === explicit
          // A change-policy request is bound to the head, not to one evaluation of it.
          : request.decision_name === "change-policy" ? request.subject.digest === decisionRevision(current.commit)
          : presentation.evaluation_id === currentEvaluation) &&
        (reply?.kind !== "bless" || request.target === reply.doc + "#" + reply.section) &&
        (reply?.kind !== "waive" || request.target === reply.indicator && request.decision_name === "accept-health-regression") &&
        (reply?.kind !== "not-useful" || presentation.proof.finding_ids?.includes(reply.finding_id)));
      const delegated = new Map<string, { actors: string[]; via: Record<string, string> }>();
      for (const { request, presentation } of matching) {
        delegated.set(request.request_id, delegationActors(snapshot, input.delegation, request, event.created_at,
          presentation.proof.minimum_strength, committers));
      }
      const eligibleForActor = matching.filter(({ request, presentation }) =>
        presentation.proof.owners.some(({ id, forge_accounts }) =>
          (request.allowed_actors.includes(id) || delegated.get(request.request_id)?.actors.includes(id)) &&
          forge_accounts.some((account) => sameLogin(account, event.actor_login))));
      const signedFor = prepared?.signed ? matching.filter(({ request }) => request.request_id === prepared!.request_id) : [];
      const eligible = reply?.kind === "sign" && signedFor.length ? signedFor :
        explicit === undefined && eligibleForActor.length ? eligibleForActor : matching;
      const binding = eligible[0] ?? (bindings.length === 1 ? bindings[0] : undefined);
      const observation = {
        forge_source_id: event.source_id, content_digest: event.content_digest, created_at: event.created_at,
        ...(event.observed_at ? { observed_at: event.observed_at } : {}),
        ...(event.kind === "pull_request_review" ? { reviewed_commit: event.reviewed_commit, state: event.state } : {}),
        ...(event.kind === "pull_request_review" && (event.edited === true || event.state.toLowerCase() !== "approved") ? { revoked: true as const } : {}),
      };
      const signedChanges = binding && prepared?.request_id === binding.request.request_id ? prepared.changes : {};
      const signed = binding && prepared?.request_id === binding.request.request_id ? prepared.signed : null;
      // At `assure`, facts that cannot be read now are unknown: what the request was shown with does not stand in.
      const strict = input.level === "assure" || binding?.presentation.proof.level === "assure";
      let proof = binding ? { ...binding.presentation.proof,
        ...(input.committers ? { committers: input.committers } : {}),
        ...(input.bots ? { bots: input.bots } : {}) } : undefined;
      if (proof && strict && input.committers === null) {
        const { committers: _shown, ...rest } = proof;
        proof = rest;
      }
      if (proof && strict && input.bots === null) {
        const { bots: _shown, ...rest } = proof;
        proof = rest;
      }
      result = binding ? recordAnswer(binding.request, event, {
        current_evaluation_id: currentEvaluation, current_tested_commit: current.commit,
        presentation: { ...binding.presentation, proof: proof ?? binding.presentation.proof }, eligible_count: eligible.length,
        delegated_actors: delegated.get(binding.request.request_id)?.actors ?? [],
        delegation_via: delegated.get(binding.request.request_id)?.via ?? {},
        ...(signed ? { signed } : {}),
      }) : { decision: null, observation, findings: [] };
      // A campaign approval outlives the commit it was asked at; what it stands on is the policy's content.
      if (result.decision && binding?.request.decision_name === "campaign-approval" && input.policyDigest) {
        Object.assign(result.decision, { "x-policy-digest": input.policyDigest });
      }
      if (binding && reply?.kind === "sign" && !signed) {
        result.findings.push({ code: "TN-DEC-ACTOR", severity: "error", rule: null, file: null, line: null,
          ...message("TN-DEC-ACTOR", { actor: event.actor_login }) });
      }
      // What separation was checked against is kept: for signed answers, and at `assure` for every answer.
      if (binding && (reply?.kind === "sign" || strict)) {
        const committers = strict ? proof?.committers : input.committers ?? binding.presentation.proof.committers;
        const bots = strict ? proof?.bots : input.bots ?? binding.presentation.proof.bots;
        if (Array.isArray(committers)) result.observation.committers = committers;
        if (Array.isArray(bots)) result.observation.bots = bots;
      }
      // At `assure` unknown authorship counts as no approval: nobody can show the answer is not the author's own.
      // The recorder gives `null` when it cannot read them; a caller that gives no facts at all is as before.
      if ((result.decision?.kind === "approve" || result.decision?.kind === "waive") &&
          strict && (input.committers === null || input.bots === null)) {
        result = { ...result, decision: null, findings: [...result.findings,
          { code: "TN-GATE-UNKNOWN", severity: "error", rule: null, file: null, line: null,
            ...message("TN-GATE-UNKNOWN", { missing: "the list of the change's committers and bot accounts" }) }] };
      }
      const revoked = event.kind === "pull_request_review" && !active(fallback, { source_kind: event.kind, repository: event.repository, observation });
      if (revoked) result = { ...result, decision: null };
      filename = binding ? stem + answerRecorderKey(binding.request, event) + ".json" : fallback;
      const entry: StoredDecisionObservation = { kind: "decision-observation", schema_version: 1, data: {
        ...result, repository: event.repository, pr, source_kind: event.kind,
        ...(binding ? { request_id: binding.request.request_id } : {}),
      } };
      const files: Lines = { ...(result.decision ? signedChanges : {}), [filename]: jcs(entry) + "\n" };
      if (result.decision && binding) {
        if (!validate("decision", result.decision).ok) throw new Error("invalid request-bound decision");
        const all = stored.flatMap(([name, record]) => record.data.candidate && active(name, record.data) ? [record.data.candidate] : []);
        const resolves = binding.presentation.proof.resolve_source_ids?.includes(event.source_id) === true;
        const resolutions = stored.flatMap(([name, record]) => record.data.candidate && record.data.authorized_resolution && active(name, record.data) ?
          [record.data.candidate] : []);
        const agreed = decisionConsensus(binding.request, [...all, result.decision],
          resolves ? [...resolutions, result.decision] : resolutions);
        entry.data.candidate = result.decision;
        if (resolves) entry.data.authorized_resolution = true;
        const outcome: DecisionAnswer = { ...result, decision: agreed.decision, findings: [...result.findings, ...agreed.findings] };
        const decision = agreed.decision;
        if (decision && (resolves || !all.some((candidate) => candidate.request_id === decision.request_id &&
            candidate.evaluation_id === decision.evaluation_id))) {
          const name = "decisions/" + answerRecorderKey(binding.request, event) + ".json";
          files[name] = jcs(decision) + "\n";
        }
        result = outcome;
        Object.assign(entry.data, outcome);
        files[filename] = jcs(entry) + "\n";
      }
      return orderedImmutable(snapshot, files);
    }, input.wait ?? decisionRetry, async (snapshot) => {
      await prepare(snapshot);
      if (!input.delegation || !delegationNeeded(snapshot, event.repository, "pr-" + pr)) return;
      const source = input.delegation.committers;
      // A list that cannot be read stays unknown: no delegation counts without it.
      committers = typeof source === "function" ? await source().catch(() => undefined) : source;
    });
  return { kept, filename, result: kept ? result! : { ...result!, decision: null } };
}
