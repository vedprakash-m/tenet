import { utcSeconds } from "../core/clock.js";
import type { CommandOutcome } from "../core/commands.js";
import { confine } from "../core/fs.js";
import { fail } from "../core/output.js";
import { readYaml } from "../core/yaml.js";
import { activeLeases } from "../kernel/leases.js";
import { loadKit } from "../policy/index.js";
import type { Event } from "../types/generated.js";
import { objectValue, openWorkRequests, projectWorkNext, quickAlias } from "../views/next.js";
import { refuseWork, staleWork, workFinding } from "./diagnostics.js";
import {
  appendEvents, localActor, makeEvent, mutationResult, nowStamp, projectedWork, requireWork, withWorkLock,
  workingEvents, writesFor, type WorkOptions, leaseWarnings,
} from "./store.js";

async function mutate(context: WorkOptions,
  operation: (snapshot: Awaited<ReturnType<typeof requireWork>>, events: Event[], actor: string) => Promise<CommandOutcome>) {
  const { work } = await requireWork(context);
  return withWorkLock(context.cwd, work.alias, async () => {
    const snapshot = await requireWork({ ...context, work: work.alias });
    if (!snapshot.directory) return refuseWork("TN-USAGE-WORK");
    if (snapshot.findings.length || snapshot.reduced.findings.some(({ severity }) => severity === "error")) {
      throw fail("TN-SCHEMA", "The work event stream is invalid.", "Repair its recorded findings before trying again.");
    }
    return operation(snapshot, await workingEvents(context, snapshot), await localActor(context.cwd));
  });
}

type Snapshot = Awaited<ReturnType<typeof requireWork>>;

function duplicate(snapshot: Snapshot, context: WorkOptions, events: Event[], existing: Event) {
  return { result: mutationResult(snapshot, events, nowStamp(context), []),
    findings: [workFinding("TN-WORK-DUPLICATE", { event: existing.id })] };
}

async function append(context: WorkOptions, snapshot: Snapshot, previous: Event[], events: Event[]) {
  const written = await appendEvents(context.cwd, writesFor(snapshot), events);
  return mutationResult(snapshot, [...previous, ...events], nowStamp(context), written);
}

async function tasks(cwd: string, directory: string | null): Promise<string[]> {
  if (!directory) return [];
  const record = objectValue(await readYaml(await confine(directory + "/tasks.yaml", cwd)));
  if (!Array.isArray(record.tasks)) throw fail("TN-SCHEMA", "Invalid tasks.yaml.", "List tasks as {id, text}.");
  const seen = new Set<string>();
  for (const task of record.tasks) {
    const entry = objectValue(task);
    if (typeof entry.id !== "string" || !/^T-[0-9]+$/.test(entry.id) ||
        seen.has(entry.id) || typeof entry.text !== "string") {
      throw fail("TN-SCHEMA", "Invalid or duplicate task ID.", "Use distinct IDs of the form T-1.");
    }
    seen.add(entry.id);
  }
  return [...seen];
}

// Depends on unapproved #151 D5.
export function taskDone(context: WorkOptions & { task: string }) {
  return mutate(context, async (snapshot, events, actor) => {
    if (!(await tasks(context.cwd, snapshot.directory)).includes(context.task)) return refuseWork("TN-USAGE-WORK");
    const existing = events.find(({ type, data }) => type === "work.changed" &&
      Array.isArray(data?.tasks_done) && data.tasks_done.includes(context.task));
    if (existing) return duplicate(snapshot, context, events, existing);
    const event = makeEvent(context, snapshot.work.alias, events, actor, "work.changed", { tasks_done: [context.task] });
    const findings = leaseWarnings(events, nowStamp(context), actor);
    return { result: await append(context, snapshot, events, [event]), findings };
  });
}

function positiveMinutes(minutes: number): boolean {
  return Number.isSafeInteger(minutes) && minutes >= 1 && minutes <= 240;
}

function leasePath(value: string): string {
  if (!value || value.includes("\\") || value.split("/").some((part) => !part || part === ".." || part === ".")) {
    throw fail("TN-PATH-ESCAPE", "Invalid lease path " + value + ".", "Use a repository-relative path with forward slashes.");
  }
  return value;
}

function takeFence(event: Event) {
  return typeof event.data?.fence === "string" ? event.data.fence : event.id;
}

// Depends on unapproved #151 D10. Renewals keep the original fence and release the earlier take.
export function workLease(context: WorkOptions & { paths?: string[]; minutes?: number }) {
  const minutes = context.minutes ?? 30;
  if (!positiveMinutes(minutes)) return refuseWork("TN-USAGE-WORK");
  const paths = context.paths ? [...new Set(context.paths.map(leasePath))].sort() : undefined;
  return mutate(context, async (snapshot, events, actor) => {
    for (const relative of paths ?? []) await confine(relative, context.cwd);
    const asOf = nowStamp(context);
    const currentId = activeLeases(events, asOf).filter((lease) => lease.by === actor).at(-1)?.event_id;
    const current = events.find(({ id }) => id === currentId);
    const expires = utcSeconds(new Date(context.now().getTime() + minutes * 60_000));
    const take = makeEvent(context, snapshot.work.alias, events, actor, "lease.taken", {
      owner: actor, expires, strength: "advisory",
      ...(paths ? { paths } : {}),
      ...(current ? { renews: current.id, fence: takeFence(current) } : {}),
    });
    const effects = current ? [take, makeEvent(context, snapshot.work.alias, [...events, take], actor,
      "lease.released", { lease_event: current.id })] : [take];
    const result = await append(context, snapshot, events, effects);
    return { result: { ...result, lease: { id: take.id, expires } }, findings: leaseWarnings(events, asOf, actor, paths) };
  });
}

export function workRelease(context: WorkOptions & { lease: string }) {
  return mutate(context, async (snapshot, events, actor) => {
    const take = events.find(({ id, type }) => id === context.lease && type === "lease.taken");
    if (!take || take.by !== actor) return refuseWork("TN-WORK-AUTHORITY", {
      actor, action: "release a lease", reason: "the take is missing or belongs to another actor",
      who: take?.by ?? "the lease owner", reply: "the release",
    });
    const old = events.find(({ type, data }) => type === "lease.released" && data?.lease_event === take.id);
    if (old) return duplicate(snapshot, context, events, old);
    const release = makeEvent(context, snapshot.work.alias, events, actor, "lease.released", { lease_event: take.id });
    return { result: await append(context, snapshot, events, [release]) };
  });
}

async function readPack(snapshot: Snapshot, cwd: string) {
  const kit = await loadKit(snapshot.policy);
  return objectValue(await readYaml(await confine("packs/minimal/pack.yaml", kit.path)));
}

function lastGate(events: readonly Event[], station: string) {
  return events.filter(({ type, data }) => type === "gate" && data?.station === station)
    .sort((a, b) => a.id.localeCompare(b.id)).at(-1);
}

// Depends on unapproved #151 D2.
export function workMove(context: WorkOptions & { to: string; reason?: string }) {
  return mutate(context, async (snapshot, events, actor) => {
    const work = projectedWork(snapshot, events, nowStamp(context));
    const from = work.station ?? "unknown";
    if (from === context.to) {
      const old = events.findLast(({ type, data }) => ["work.moved", "work.created"].includes(type) && data?.station === from);
      if (old) return duplicate(snapshot, context, events, old);
    }
    const hasPr = quickAlias.test(work.alias) || events.some(({ data }) => Number.isInteger(objectValue(data?.forge).pr));
    const pack = await readPack(snapshot, context.cwd);
    const stations = Array.isArray(pack.stations) ? pack.stations.map((entry) => objectValue(entry).id) : [];
    const loopBack = Array.isArray(pack.loop_backs) && pack.loop_backs.some((edge) =>
      objectValue(edge).from === from && objectValue(edge).to === context.to);
    const forward = stations.indexOf(from) >= 0 && stations[stations.indexOf(from) + 1] === context.to;
    if (hasPr && (forward && context.to === "verify" || from === "verify" && context.to === "integrate")) {
      return refuseWork("TN-WORK-EDGE", { from, to: context.to, work: work.alias, reason: "the forge owns this edge",
        forge: context.to === "verify" ? "Mark the pull request ready" : "Merge the pull request through the forge" });
    }
    if ((!loopBack && !forward) || !work.station || work.endpoint || snapshot.reduced.conflicts.length || context.to === "close") {
      return refuseWork("TN-WORK-EDGE", { from, to: context.to, work: work.alias, reason: "no applicable local edge",
        forge: "Use the action listed by the current pack" });
    }
    if (forward && lastGate(snapshot.events, from)?.data?.verdict !== "advance") {
      return staleWork("Station exit evaluation", "advance", "pending or refused", "the move was requested");
    }
    const event = makeEvent(context, work.alias, events, actor, "work.moved", {
      station: context.to, ...(context.reason ? { reason: context.reason } : {}),
    });
    return { result: await append(context, snapshot, events, [event]), findings: leaseWarnings(events, nowStamp(context), actor) };
  });
}

export function workClose(context: WorkOptions & { cancel?: boolean; supersede?: string; reason?: string }) {
  return mutate(context, async (snapshot, events, actor) => {
    const work = projectedWork(snapshot, events, nowStamp(context));
    const previous = events.find(({ type }) => type === "work.closed");
    if (previous) return duplicate(snapshot, context, events, previous);
    if (context.cancel || context.supersede) {
      return refuseWork("TN-WORK-AUTHORITY", { actor, action: "close this way", reason: "close-work proof is required",
        who: "the Owner", reply: "a forge-verified close-work decision" });
    }
    if (work.station !== "integrate" || snapshot.reduced.conflicts.length) {
      return refuseWork("TN-WORK-EDGE", { from: work.station ?? "unknown", to: "close", work: work.alias,
        reason: "the work has not reached integrate", forge: "Complete integrate first" });
    }
    const integrate = lastGate(snapshot.events, "integrate");
    const verify = lastGate(snapshot.events, "verify");
    const endpoint = integrate?.data?.verdict === "advance" ? "integrated"
      : (!integrate && verify?.data?.verdict === "advance" ? "checked" : null);
    if (!endpoint) return staleWork("Closing evaluation", "an eligible recorded closure", "pending or refused", "closure was requested");
    const event = makeEvent(context, work.alias, events, actor, "work.closed", {
      endpoint, ...(context.reason ? { reason: context.reason } : {}),
    });
    return { result: await append(context, snapshot, events, [event]) };
  });
}

export async function workNext(context: WorkOptions) {
  const { work } = await requireWork(context);
  const result = await projectWorkNext(context.cwd, work.alias, nowStamp(context));
  if (!result) return refuseWork("TN-USAGE-WORK");
  return { result };
}

export async function workInspect(context: WorkOptions) {
  const snapshot = await requireWork(context);
  const events = quickAlias.test(snapshot.work.alias) ? await workingEvents(context, snapshot) : snapshot.events;
  const by = (pattern: RegExp) => events.filter(({ type }) => pattern.test(type));
  const pins = events.filter(({ type, data }) => type === "evidence.recorded" && typeof data?.pin === "string");
  return { result: { work: snapshot.work, events, claims: by(/^claim\./), decisions: by(/^decision\./),
    leases: activeLeases(events, nowStamp(context)), runs: by(/^run\./), pins },
    findings: [...snapshot.findings, ...snapshot.reduced.findings] };
}

export async function workStatus(context: WorkOptions) {
  const snapshot = await requireWork(context);
  const asOf = nowStamp(context);
  const events = quickAlias.test(snapshot.work.alias) ? await workingEvents(context, snapshot) : snapshot.events;
  const nextResult = await projectWorkNext(context.cwd, snapshot.work.alias, asOf);
  const action = nextResult?.next_actions[0];
  return { result: { work: snapshot.work, next: action ? { who: action.who, action: action.action, command: action.command } : null,
    open_requests: openWorkRequests(events, asOf), leases: activeLeases(events, asOf), conflicts: snapshot.reduced.conflicts },
    findings: [...snapshot.findings, ...snapshot.reduced.findings] };
}
