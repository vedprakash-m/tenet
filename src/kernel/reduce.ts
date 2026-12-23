import { jcs } from "../core/hash.js";
import { message, type MessageVars } from "../core/messages.js";
import { validate } from "../core/schema.js";
import type { Event, Finding } from "../types/generated.js";
import { eventFinding } from "./events.js";

type WireData = Record<string, unknown>;
type StructuralCode = "TN-EV-CYCLE" | "TN-EV-CROSS-WORK" | "TN-EV-DUP" | "TN-EV-NO-CREATE" | "TN-EV-ORPHAN" | "TN-EV-RESOLVE";
type TaggedFinding = { id: string; finding: Finding };
type EventGraph = { ordered: Event[]; nodes: Map<string, Event>; held: Set<string>; findings: TaggedFinding[] };

function report(findings: TaggedFinding[], id: string, code: StructuralCode, vars: MessageVars): void {
  findings.push({
    id,
    finding: { code, severity: code === "TN-EV-ORPHAN" ? "warning" : "error", file: null, line: null, rule: null, ...message(code, vars) },
  });
}

function append(edges: Map<string, string[]>, key: string, value: string): void {
  const adjacent = edges.get(key);
  if (adjacent) adjacent.push(value);
  else edges.set(key, [value]);
}

function graphComponents(
  nodes: ReadonlyMap<string, Event>,
  parents: ReadonlyMap<string, string[]>,
  children: ReadonlyMap<string, string[]>,
): string[][] {
  const visited = new Set<string>();
  const order: string[] = [];
  for (const root of nodes.keys()) {
    const retry = [{ id: root, expanded: false }];
    while (retry.length) {
      const step = retry.pop();
      if (!step) break;
      if (step.expanded) {
        order.push(step.id);
        continue;
      }
      if (visited.has(step.id)) continue;
      visited.add(step.id);
      retry.push({ id: step.id, expanded: true });
      for (const id of parents.get(step.id) ?? []) retry.push({ id, expanded: false });
    }
  }
  visited.clear();
  const result: string[][] = [];
  while (order.length) {
    const root = order.pop();
    if (root === undefined || visited.has(root)) continue;
    const pending = [root];
    const component: string[] = [];
    while (pending.length) {
      const id = pending.pop();
      if (id === undefined || visited.has(id)) continue;
      visited.add(id);
      component.push(id);
      pending.push(...(children.get(id) ?? []));
    }
    result.push(component);
  }
  return result;
}

function holdDescendants(held: Set<string>, children: ReadonlyMap<string, string[]>): void {
  const pending = [...held];
  for (let cursor = 0; cursor < pending.length; cursor += 1) {
    const id = pending[cursor];
    if (id === undefined) break;
    for (const child of children.get(id) ?? []) {
      if (held.has(child)) continue;
      held.add(child);
      pending.push(child);
    }
  }
}

function insertSorted(ids: string[], id: string): void {
  let low = 0;
  let high = ids.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((ids[middle] ?? "") > id) low = middle + 1;
    else high = middle;
  }
  ids.splice(low, 0, id);
}

function orderGraph(
  nodes: ReadonlyMap<string, Event>,
  parents: ReadonlyMap<string, string[]>,
  children: ReadonlyMap<string, string[]>,
  held: ReadonlySet<string>,
): Event[] {
  const counts = new Map<string, number>();
  const ready: string[] = [];
  for (const id of nodes.keys()) {
    if (held.has(id)) continue;
    const count = parents.get(id)?.length ?? 0;
    counts.set(id, count);
    if (count === 0) ready.push(id);
  }
  ready.sort().reverse();
  const ordered: Event[] = [];
  for (let id = ready.pop(); id !== undefined; id = ready.pop()) {
    const event = nodes.get(id);
    if (!event) continue;
    ordered.push(event);
    for (const child of children.get(id) ?? []) {
      const count = counts.get(child);
      if (count === undefined) continue;
      counts.set(child, count - 1);
      if (count === 1) insertSorted(ready, child);
    }
  }
  return ordered;
}

function graphFor(input: readonly Event[], work: string): EventGraph {
  const findings: TaggedFinding[] = [];
  const held = new Set<string>();
  const candidates = new Map<string, Map<string, Event>>();
  for (const event of input) {
    const result = validate("event", event, { propertyPointers: true });
    if (!result.ok) {
      if (event.work === work) {
        held.add(event.id);
        for (const pointer of new Set(result.errors.map((error) => error.pointer))) {
          findings.push({ id: event.id, finding: eventFinding(null, "event", pointer) });
        }
      }
      continue;
    }
    const versions = candidates.get(event.id) ?? new Map();
    try {
      versions.set(jcs(event), event);
      candidates.set(event.id, versions);
    } catch {
      if (event.work === work) {
        held.add(event.id);
        findings.push({ id: event.id, finding: eventFinding(null, "event", "") });
      }
    }
  }

  const local = new Map<string, Event>();
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  for (const [id, versions] of candidates) {
    const matching = [...versions.values()].find((event) => event.work === work);
    if (!matching) continue;
    if (versions.size > 1) {
      held.add(id);
      report(findings, id, "TN-EV-DUP", { id });
    }
    local.set(id, matching);
  }
  for (const event of local.values()) {
    if (held.has(event.id)) continue;
    for (const predecessor of new Set(event.prev)) {
      append(children, predecessor, event.id);
      if (local.has(predecessor)) {
        append(parents, event.id, predecessor);
      } else if (candidates.has(predecessor)) {
        held.add(event.id);
        report(findings, event.id, "TN-EV-CROSS-WORK", { id: event.id, prev: predecessor });
      } else if (!held.has(predecessor)) {
        held.add(event.id);
        report(findings, event.id, "TN-EV-ORPHAN", { id: event.id, prev: predecessor });
      }
    }
  }

  // Analyze the graph before removing blocked descendants so actual cycles are distinguished from their dependents.
  const localChildren = new Map([...children].filter(([id]) => local.has(id)));
  for (const component of graphComponents(local, parents, localChildren)) {
    const root = component.sort()[0];
    if (root === undefined || (component.length === 1 && !parents.get(root)?.includes(root))) continue;
    for (const id of component) held.add(id);
    report(findings, root, "TN-EV-CYCLE", { id: root });
  }
  holdDescendants(held, children);
  return { ordered: orderGraph(local, parents, children, held), nodes: local, held, findings };
}

export function orderedEvents(input: readonly Event[], work: string): Event[] {
  return graphFor(input, work).ordered;
}

export type ReplayPack = { replay?: { pending_hours?: number }; pending_hours?: number };
export type TentativeMove = { event_id: string; station: string; time: string; deadline: string; status: "tentative" | "unjustified" };
export type ReducedWork = {
  state: WireData | null;
  justified_station: string | null;
  tentative_moves: TentativeMove[];
  conflicts: string[][];
  findings: Finding[];
  applied: string[];
  held: string[];
};

function tentativeMove(event: Event, asOf: string, pack: ReplayPack): TentativeMove | undefined {
  const { time, data } = event;
  if (event.type !== "work.moved" || data?.tentative !== true || typeof data.station !== "string" || !time) return undefined;
  const deadline = new Date(Date.parse(time) + (pack.replay?.pending_hours ?? pack.pending_hours ?? 24) * 3_600_000)
    .toISOString().replace(/\.000Z$/, "Z");
  return { event_id: event.id, station: data.station, time, deadline,
    status: Date.parse(asOf) >= Date.parse(deadline) ? "unjustified" : "tentative" };
}

function changesFor(event: Event): [string, unknown][] {
  const data = event.data ?? {};
  switch (event.type) {
    case "work.created":
    case "work.changed":
      return Object.entries(data).filter(([key]) => key !== "forge");
    case "work.moved":
      return data.tentative === true || typeof data.station !== "string" ? [] : [["station", data.station]];
    case "work.status":
      return typeof data.status === "string" ? [["status", data.status]] : [];
    case "work.closed":
      return [...(Object.hasOwn(data, "endpoint") ? [["endpoint", data.endpoint] as [string, unknown]] : []),
        ...(typeof data.station === "string" ? [["station", data.station] as [string, unknown]] : [])];
    case "claim.stated": {
      const claim = data.claim;
      if (!claim || typeof claim !== "object" || Array.isArray(claim) || !("id" in claim) || typeof claim.id !== "string") return [];
      return [["claim:" + claim.id, claim]];
    }
    default:
      return [];
  }
}

type WorkEdit = { event: Event; changes: [string, unknown][] };

function ancestry(graph: EventGraph): (ancestor: string, descendant: Event) => boolean {
  const position = new Map(graph.ordered.map((event, index) => [event.id, index]));
  return (ancestor, descendant) => {
    const earliest = position.get(ancestor);
    if (earliest === undefined) return false;
    const seen = new Set<string>();
    const todo = [...descendant.prev];
    while (todo.length) {
      const id = todo.pop();
      if (id === undefined || seen.has(id)) continue;
      if (id === ancestor) return true;
      seen.add(id);
      if ((position.get(id) ?? -1) <= earliest) continue;
      todo.push(...(graph.nodes.get(id)?.prev ?? []));
    }
    return false;
  };
}

function edgesFor(edits: readonly WorkEdit[], reaches: ReturnType<typeof ancestry>): Map<string, Set<string>> {
  const fields = new Map<string, WorkEdit[]>();
  let stateHeads: WorkEdit[] = [];
  let closes: WorkEdit[] = [];
  const advance = (heads: WorkEdit[], edit: WorkEdit) =>
    [...heads.filter((head) => !reaches(head.event.id, edit.event)), edit];
  for (const edit of edits) {
    stateHeads = advance(stateHeads, edit);
    closes = closes.filter((head) => !reaches(head.event.id, edit.event));
    if (edit.event.type === "work.closed") closes.push(edit);
    for (const [key] of edit.changes) fields.set(key, advance(fields.get(key) ?? [], edit));
  }

  const collisions = new Map<string, Set<string>>();
  function add(left: WorkEdit, right: WorkEdit): void {
    if (left.event.id === right.event.id ||
        reaches(left.event.id, right.event) || reaches(right.event.id, left.event) ||
        !incompatible(left, right)) return;
    for (const [id, other] of [[left.event.id, right.event.id], [right.event.id, left.event.id]] as const) {
      const peers = collisions.get(id) ?? new Set<string>();
      peers.add(other);
      collisions.set(id, peers);
    }
  }
  for (const heads of fields.values()) {
    for (const [index, head] of heads.entries()) {
      for (const other of heads.slice(index + 1)) add(head, other);
    }
  }
  for (const closed of closes) for (const head of stateHeads) add(closed, head);
  return collisions;
}

function incompatible(left: WorkEdit, right: WorkEdit): boolean {
  if (left.event.type === "work.closed" || right.event.type === "work.closed") return true;
  const theirs = new Map(right.changes);
  return left.changes.some(([key, value]) =>
    theirs.has(key) && (key.startsWith("claim:") || jcs(value) !== jcs(theirs.get(key))));
}

function conflictHeads(collisions: Map<string, Set<string>>): string[][] {
  const groups: string[][] = [];
  const seen = new Set<string>();
  for (const [id, peers] of collisions) {
    if (seen.has(id) || peers.size === 0) continue;
    const pending = [id];
    const group: string[] = [];
    while (pending.length) {
      const next = pending.pop();
      if (next === undefined || seen.has(next)) continue;
      seen.add(next);
      group.push(next);
      pending.push(...(collisions.get(next) ?? []));
    }
    groups.push(group.sort());
  }
  return groups.sort((left, right) => (left[0] ?? "") < (right[0] ?? "") ? -1 : 1);
}

function materialize(edits: readonly WorkEdit[], conflicts: readonly string[][]): WireData {
  const blocked = new Set(conflicts.flat());
  const fields = new Map<string, unknown>();
  const claims = new Map<string, unknown>();
  for (const { event, changes } of edits) {
    if (blocked.has(event.id)) continue;
    for (const [key, value] of changes) {
      if (key.startsWith("claim:")) claims.set(key.slice(6), value);
      else fields.set(key, value);
    }
  }
  if (claims.size) fields.set("claims", Object.fromEntries(claims));
  return Object.fromEntries(fields);
}

export type ReplayContext = { work?: string; eligibleResolveIds?: ReadonlySet<string> | readonly string[] };

export function reduce(
  input: readonly Event[], pack: ReplayPack, asOf: string, context: ReplayContext = {},
): ReducedWork {
  const works = [...new Set(input.map(({ work }) => work))];
  if (context.work === undefined && works.length > 1) throw new TypeError("work is required for mixed event streams");
  return replayWorkGraph(input, context.work ?? works[0] ?? "", pack, asOf, new Set(context.eligibleResolveIds));
}

export function replayWorkGraph(
  input: readonly Event[], work: string, pack: ReplayPack, asOf: string,
  eligibleResolveIds: ReadonlySet<string> = new Set(),
): ReducedWork {
  const graph = graphFor(input, work);
  const finish = (
    state: WireData | null, conflicts: string[][],
    tentative_moves: TentativeMove[], applied: string[],
  ): ReducedWork => {
    graph.findings.sort((a, b) => {
      if (a.finding.code < b.finding.code) return -1;
      if (a.finding.code > b.finding.code) return 1;
      if (a.id < b.id) return -1;
      return a.id > b.id ? 1 : 0;
    });
    return {
      state, justified_station: typeof state?.station === "string" ? state.station : null,
      tentative_moves, conflicts, findings: graph.findings.map(({ finding }) => finding),
      applied, held: [...graph.held].sort(),
    };
  };
  const creations = graph.ordered.filter((event) =>
    event.type === "work.created" && event.prev.length === 0 && typeof event.data?.station === "string");
  const uniqueCreation = creations.length === 1 ? creations[0] : undefined;
  const creationIds = creations.map(({ id }) => id);
  const creationResolution = creations.length > 1 ? graph.ordered.find((event) =>
    event.type === "decision.made" && event.data?.kind === "resolve" &&
    typeof event.data?.keep === "string" && creationIds.includes(event.data.keep) &&
    eligibleResolveIds.has(event.id) && creationIds.every((id) => event.prev.includes(id))) : undefined;
  const creation = uniqueCreation ?? creations.find(({ id }) => id === creationResolution?.data?.keep);
  if (!creation) {
    report(graph.findings, creations[0]?.id ?? "", "TN-EV-NO-CREATE", { work });
    return finish(null, [], [], []);
  }

  const reaches = ancestry(graph);
  const tentative: TentativeMove[] = [];
  const edits: WorkEdit[] = [];
  const applied: string[] = [];
  const byId = new Map<string, WorkEdit>();
  for (const event of graph.ordered) {
    if (event.type === "work.created" && event.id !== creation.id) continue;
    if (event.prev.some((id) => graph.held.has(id))) {
      graph.held.add(event.id);
      continue;
    }
    const provisional = tentativeMove(event, asOf, pack);
    if (provisional) tentative.push(provisional);

    let changes = changesFor(event);
    if (event.type === "decision.made" && event.data?.kind === "resolve" && event !== creationResolution) {
      const keep = event.data.keep;
      const heads = conflictHeads(edgesFor(edits, reaches)).find((group) => typeof keep === "string" && group.includes(keep));
      const retained = typeof keep === "string" ? byId.get(keep) : undefined;
      if (!eligibleResolveIds.has(event.id) || !heads?.every((id) => event.prev.includes(id)) || !retained) {
        graph.held.add(event.id);
        report(graph.findings, event.id, "TN-EV-RESOLVE", { id: event.id });
        continue;
      }
      changes = retained.changes;
    }
    if (changes.length) {
      const edit = { event, changes };
      byId.set(event.id, edit);
      edits.push(edit);
    }
    applied.push(event.id);
  }
  tentative.sort((a, b) => a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0);
  const conflicts = conflictHeads(edgesFor(edits, reaches));
  const blocked = new Set(conflicts.flat());
  for (const group of conflicts) {
    const members = group.map((id) => graph.nodes.get(id));
    for (const event of members) {
      if (event?.data?.forge && members.some((other) => other?.id !== event.id && other?.data?.forge && other.time === event.time)) {
        graph.held.add(event.id);
      }
    }
  }
  return finish(materialize(edits, conflicts), conflicts, tentative, applied.filter((id) => !blocked.has(id)));
}
