import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { catFileBatch, git, readBlobsById, readRawTree, writeRefFiles } from "../core/git.js";
import { jcs, ulid } from "../core/hash.js";
import { validate } from "../core/schema.js";
import { eventFinding } from "../kernel/events.js";
import { reduce, type ReplayPack } from "../kernel/reduce.js";
import type { Event, ProofCard } from "../types/generated.js";
import type { VerificationBundle } from "./bundle.js";
import { forgeFacts, lifecycleDestination, observationPath, observationRecord, staleLifecycleDelivery, type ForgeFacts, type ForgeObservation, type LifecycleDelivery, type ObservationReason } from "./forge.js";

const recordsRef = "refs/tenet/records";
type Run = Pick<VerificationBundle["run"], "id" | "attempt">;
export type RecordEntry = {
  work: string;
  run: Run;
  startedAt: string;
  at: string;
  card: ProofCard;
  rules?: ProofCard["rules"];
};
export type RunLocator = Run & { startedAt: string; evaluation_id: string };
type Lines = Record<string, string>;
export type RecordsSnapshot = { tip: string | null; files: Lines };
export interface RecordsStore {
  read(paths: string[]): Promise<RecordsSnapshot>;
  write(snapshot: RecordsSnapshot, files: Lines, message: string): Promise<boolean>;
}

function safeKey(value: string): string {
  if (!/^[A-Za-z0-9-]+$/.test(value)) throw new Error("invalid record key");
  return value;
}

export function recordsFiles(entry: RecordEntry, snapshot: RecordsSnapshot): Lines {
  const prefix = `proof/${safeKey(entry.work)}/`;
  const id = safeKey(entry.card.evaluation_id);
  const key = `${prefix}${id}/${safeKey(entry.run.id)}-${entry.run.attempt}.json`;
  const latest = `${prefix}latest`;
  const month = `rules/${entry.at.slice(0, 7)}.jsonl`;
  const content = `${jcs(entry.card)}\n`;
  const existing = snapshot.files[key];
  if (existing !== undefined) {
    if (existing !== content) throw new Error("record key already holds different content");
    return {};
  }
  const files: Lines = { [key]: content };
  const previous = snapshot.files[latest];
  const last = previous ? JSON.parse(previous) as RunLocator : undefined;
  if (!last || Date.parse(entry.startedAt) > Date.parse(last.startedAt) ||
    (Date.parse(entry.startedAt) === Date.parse(last.startedAt) && entry.run.id === last.id && entry.run.attempt > last.attempt)) {
    files[latest] = `${jcs({ ...entry.run, startedAt: entry.startedAt, evaluation_id: id })}\n`;
  }
  const outcomes = entry.rules ?? entry.card.rules;
  if (outcomes.length) {
    const lines = outcomes.map(({ rule, mode, would_block }) => jcs({
      evaluation_id: id, run: entry.run, pr: entry.work === "main" ? null : Number(entry.work.slice(3)),
      rule, mode, would_block, at: entry.at,
    }));
    files[month] = `${(snapshot.files[month] ?? "") + lines.join("\n")}\n`;
  }
  return files;
}

export async function keepRecord(
  store: RecordsStore,
  entry: RecordEntry,
  wait: () => Promise<unknown> = () => delay(500 + Math.floor(Math.random() * 2501)),
): Promise<boolean> {
  const prefix = `proof/${safeKey(entry.work)}/`;
  const paths = [
    `${prefix}${safeKey(entry.card.evaluation_id)}/${safeKey(entry.run.id)}-${entry.run.attempt}.json`,
    `${prefix}latest`,
    `rules/${entry.at.slice(0, 7)}.jsonl`,
  ];
  for (let retry = 0; retry <= 8; retry += 1) {
    const snapshot = await store.read(paths);
    const files = recordsFiles(entry, snapshot);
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
    const blobs = await catFileBatch(oid, paths, { ...options, allowMissing: true });
    return { tip: oid, files: Object.fromEntries([...blobs].map(([key, bytes]) => [key, bytes.toString("utf8")])) };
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
      const commit = await writeRefFiles(staging, files, description, options);
      try {
        await git(["push", `--force-with-lease=${recordsRef}:${snapshot.tip ?? ""}`, "origin", `${commit}:${recordsRef}`], options);
        return true;
      } catch { return false; }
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
): { kind: "proof" | "latest" | "rule-log" | "forge-observation"; schema_version: 1 | null; data: unknown; unknown_fields: string[] } {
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
    const raw: unknown = JSON.parse(bytes);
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
