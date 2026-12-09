import { mkdir, open, readFile, readdir, unlink } from "node:fs/promises";
import path from "node:path";
import { utcSeconds } from "../core/clock.js";
import { confine, writeAtomic } from "../core/fs.js";
import { jcs, ulid } from "../core/hash.js";
import { fail } from "../core/output.js";
import { validate } from "../core/schema.js";
import { activeLeases, overlaps } from "../kernel/leases.js";
import { reduce } from "../kernel/reduce.js";
import type { Event, Finding } from "../types/generated.js";
import { gitRead, nextAction, objectValue, pinnedWork, quickAlias, workSelector, type WorkProjection } from "../views/next.js";
import { refuseWork, staleWork, workFinding } from "./diagnostics.js";

export type WorkContext = { cwd: string; now: () => Date; stdin?: NodeJS.ReadableStream; stdout?: { write(text: string): unknown } };
export type WorkOptions = WorkContext & { work?: string };
type WorkSnapshot = NonNullable<Awaited<ReturnType<typeof pinnedWork>>>;

export const nowStamp = (context: WorkContext) => utcSeconds(context.now());
export const runDirectory = (work: string) => ".tenet/runs/" + work;

export async function readOptional(cwd: string, relative: string): Promise<Buffer | null> {
  try { return await readFile(await confine(relative, cwd)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function directoryEntries(cwd: string, relative: string) {
  try { return await readdir(await confine(relative, cwd), { withFileTypes: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function writeJson(cwd: string, relative: string, value: unknown): Promise<void> {
  await writeAtomic(await confine(relative, cwd), jcs(value) + "\n", { mode: 0o600 });
}

// Depends on unapproved #151 D10. Exclusivity here is confined to this worktree.
export async function withWorkLock<T>(cwd: string, work: string, action: () => Promise<T>): Promise<T> {
  const lock = await confine(runDirectory(work) + "/lock", cwd);
  await mkdir(path.dirname(lock), { recursive: true });
  let handle: Awaited<ReturnType<typeof open>>;
  try { handle = await open(lock, "wx", 0o600); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return staleWork("Work lock", "available", "held", "work was selected");
    throw error;
  }
  try { return await action(); }
  finally {
    try { await handle.close(); }
    finally { await unlink(lock); }
  }
}

export async function requireWork(context: WorkOptions): Promise<WorkSnapshot> {
  const selector = await workSelector(context.cwd, context.work);
  if (selector === null) return refuseWork("TN-USAGE-WORK");
  const snapshot = await pinnedWork(context.cwd, selector, nowStamp(context));
  if (!snapshot) return refuseWork("TN-USAGE-WORK");
  return snapshot;
}

export function writesFor(snapshot: WorkSnapshot): string {
  if (snapshot.directory) return snapshot.directory + "/events";
  if (quickAlias.test(snapshot.work.alias)) return runDirectory(snapshot.work.alias) + "/events";
  return refuseWork("TN-USAGE-WORK");
}

export async function localActor(cwd: string): Promise<string> {
  const actor = await gitRead(cwd, ["config", "--get", "user.email"]);
  if (!actor) return refuseWork("TN-WORK-AUTHORITY", {
    actor: "unidentified caller", action: "write work events", reason: "local Git identity is missing",
    who: "the actor", reply: "configure their Git identity",
  });
  return actor;
}

export function validateEvent(value: unknown): Event {
  if (!validate("event", value).ok) throw fail("TN-SCHEMA", "Invalid work event.", "Supply an event matching the event schema.");
  return value as Event;
}

export async function workingEvents(context: WorkOptions, snapshot: WorkSnapshot): Promise<Event[]> {
  const folder = writesFor(snapshot);
  const byId = new Map(snapshot.events.map((event) => [event.id, event]));
  for (const file of await directoryEntries(context.cwd, folder)) {
    if (!file.isFile() || !/^[0-7][0-9A-HJKMNP-TV-Z]{25}\.json$/.test(file.name)) continue;
    const bytes = await readOptional(context.cwd, folder + "/" + file.name);
    if (!bytes) continue;
    const event = validateEvent(JSON.parse(bytes.toString("utf8")));
    if (event.work !== snapshot.work.alias || file.name !== event.id + ".json") {
      throw fail("TN-SCHEMA", "Event work or file name does not match.", "Move the record to its assigned work stream.");
    }
    const previous = byId.get(event.id);
    if (previous && jcs(previous) !== jcs(event)) {
      throw fail("TN-EV-DUP", "Event " + event.id + " already has different content.", "Restore the original record and use a new event ID.");
    }
    byId.set(event.id, event);
  }
  return [...byId.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function eventHeads(events: readonly Event[]): string[] {
  const consumed = new Set(events.flatMap((event) => event.prev));
  return events.filter(({ id }) => !consumed.has(id)).map(({ id }) => id).sort();
}

export function makeEvent(context: WorkContext, alias: string, events: readonly Event[], actor: string,
  type: string, data: NonNullable<Event["data"]>): Event {
  return validateEvent({ id: ulid(context.now), prev: eventHeads(events), type, data,
    work: alias, by: actor, time: nowStamp(context) });
}

export async function preflightEvents(cwd: string, folder: string, events: readonly Event[]): Promise<string[]> {
  const missing: string[] = [];
  for (const event of events) {
    validateEvent(event);
    const relative = folder + "/" + event.id + ".json";
    const bytes = await readOptional(cwd, relative);
    if (!bytes) missing.push(event.id);
    else if (bytes.toString("utf8") !== jcs(event) + "\n") {
      throw fail("TN-EV-DUP", "Event " + event.id + " already has different bytes.", "Restore the original record.");
    }
  }
  return missing;
}

export async function appendEvents(cwd: string, folder: string, events: readonly Event[]): Promise<string[]> {
  const sorted = [...events].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const missing = new Set(await preflightEvents(cwd, folder, sorted));
  for (const event of sorted) {
    if (missing.has(event.id)) await writeJson(cwd, folder + "/" + event.id + ".json", event);
  }
  return [...missing];
}

export function projectedWork(snapshot: WorkSnapshot, events: readonly Event[], asOf: string): WorkProjection {
  const reduced = reduce(events, {}, asOf, { work: snapshot.work.alias });
  const state = objectValue(reduced.state);
  const text = (value: unknown) => typeof value === "string" ? value : null;
  return { alias: snapshot.work.alias, id: text(state.ulid) ?? snapshot.work.id,
    station: reduced.justified_station, status: text(state.status),
    lane: text(state.lane), endpoint: text(state.endpoint) };
}

// Depends on unapproved #151 D3.
export function mutationResult(snapshot: WorkSnapshot, events: readonly Event[], asOf: string, written: string[]) {
  const work = projectedWork(snapshot, events, asOf);
  const action = nextAction(events, work, asOf)[0];
  const next = action ? { who: action.who, action: action.action, command: action.command } : null;
  return { work, events: written, next };
}

export function leaseWarnings(events: readonly Event[], asOf: string, actor: string, paths?: string[]): Finding[] {
  const leases = activeLeases(events, asOf).filter(({ by }) => by !== actor);
  const ids = paths ? new Set(overlaps(leases, paths).map(({ event_id }) => event_id)) : null;
  return leases.filter(({ event_id }) => ids === null || ids.has(event_id)).map((lease) => workFinding("TN-WORK-LEASE", {
    owner: lease.by ?? "another actor", paths: lease.paths?.join(", ") ?? "the work", expires: lease.expires_at,
  }));
}
