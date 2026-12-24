import { readdir } from "node:fs/promises";
import path from "node:path";
import { git } from "../core/git.js";
import { readYaml } from "../core/yaml.js";
import { areasOfPaths, listAreas } from "../policy/areas.js";
import { loadPolicy } from "../policy/index.js";

/** R-147: work waiting on a person, oldest first. Class approval is M2. */
export type QueueItem = {
  id: string;
  title: string;
  lane: string | null;
  waiting_on: "owner" | "review" | "escalation";
  since: string | null;
  age_days: number | null;
  areas: string[];
};
export type ReviewQueue = {
  items: QueueItem[];
  /** Folders whose packet could not be read, so their state is not known. */
  unreadable: string[];
  areas: { name: string; waiting: number; limit: number | null; over: boolean }[];
};

type Packet = {
  id?: unknown; title?: unknown; lane?: unknown; stage?: unknown; status?: unknown; blocked_by?: unknown;
  history?: { at?: unknown; to?: unknown }[];
};

function waitingOn(packet: Packet): QueueItem["waiting_on"] | null {
  if (packet.status === "waiting-owner") return "owner";
  if (packet.status === "blocked" && Array.isArray(packet.blocked_by) &&
      packet.blocked_by.some((id) => String(id).startsWith("E-"))) return "escalation";
  if (packet.status === "active" && (packet.stage === "review" || packet.stage === "validate")) return "review";
  return null;
}

/** The last move into the state it waits in; unknown when the history does not say. */
function since(packet: Packet): string | null {
  const target = packet.status === "active" ? packet.stage : packet.status;
  const entry = [...(packet.history ?? [])].reverse().find((move) => move.to === target);
  return typeof entry?.at === "string" && !Number.isNaN(Date.parse(entry.at)) ? entry.at : null;
}

async function packets(directory: string): Promise<{ found: Packet[]; unreadable: string[] }> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const found: Packet[] = [];
  const unreadable: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const value = await readYaml(path.join(directory, entry.name, "packet.yaml")) as Packet | null;
      if (typeof value?.id === "string") found.push(value);
      else unreadable.push(entry.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") unreadable.push(entry.name);
    }
  }
  return { found, unreadable };
}

/** Files each local work branch changes. A work item with no branch has no known area. */
async function branchPaths(cwd: string, ids: readonly string[]): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  const branches = (await git(["for-each-ref", "--format=%(refname:short)", "refs/heads/tenet/"], { cwd }))
    .split(/\r?\n/).filter(Boolean);
  let base = "HEAD";
  for (const ref of ["refs/remotes/origin/HEAD", "refs/heads/main", "refs/heads/master"]) {
    if (await git(["rev-parse", "--verify", "--quiet", ref], { cwd }).then(() => true, () => false)) {
      base = ref;
      break;
    }
  }
  for (const id of ids) {
    const branch = branches.find((name) => name === `tenet/${id}` || name.startsWith(`tenet/${id}-`));
    if (!branch) continue;
    const names = await git(["diff", "--name-only", "-z", `${base}...${branch}`, "--"], { cwd });
    found.set(id, names.split("\0").filter(Boolean));
  }
  return found;
}

export async function reviewQueue(cwd: string, now: Date): Promise<ReviewQueue> {
  const policy = await loadPolicy({ cwd });
  const directory = path.join(cwd, ...policy.paths.records.replaceAll("\\", "/").split("/"), "packets");
  const { found, unreadable } = await packets(directory);
  const waiting = found.flatMap((packet) => {
    const reason = waitingOn(packet);
    return reason ? [{ packet, reason }] : [];
  });
  const areas = listAreas(policy);
  const changed = areas.length && waiting.length
    ? await branchPaths(cwd, waiting.map(({ packet }) => String(packet.id)))
    : new Map<string, string[]>();
  const items = waiting.map(({ packet, reason }): QueueItem => {
    const id = String(packet.id);
    const from = since(packet);
    return {
      id,
      title: String(packet.title ?? ""),
      lane: typeof packet.lane === "string" ? packet.lane : null,
      waiting_on: reason,
      since: from,
      age_days: from === null ? null : Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 86_400_000)),
      areas: areasOfPaths(policy, changed.get(id) ?? []).areas.map(({ area }) => area.name),
    };
  });
  // Unknown age sorts first: it may be the oldest.
  items.sort((left, right) => (Date.parse(left.since ?? "") || 0) - (Date.parse(right.since ?? "") || 0) ||
    left.id.localeCompare(right.id));
  return {
    items,
    unreadable,
    areas: areas.flatMap(({ name, wip }) => {
      const count = items.filter((item) => item.areas.includes(name)).length;
      return count ? [{ name, waiting: count, limit: wip, over: wip !== null && count > wip }] : [];
    }),
  };
}

export function reviewQueueText(queue: ReviewQueue): string {
  const lines = queue.items.map((item) =>
    `${item.id} · waiting on ${item.waiting_on} · ${item.age_days === null ? "age unknown" : `${item.age_days} d`}` +
    `${item.areas.length ? ` · ${item.areas.join(", ")}` : ""} · ${item.title}`);
  for (const area of queue.areas) {
    if (area.over) lines.push(`${area.name}: ${area.waiting} waiting, over its limit of ${area.limit}`);
  }
  if (!queue.items.length) lines.push("Nothing is waiting for review.");
  for (const folder of queue.unreadable) lines.push(`${folder}: packet.yaml could not be read`);
  return lines.join("\n") + "\n";
}
