import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { writeAtomic } from "../core/fs.js";
import { authoritativeBranch, catFileBatch, forgeRepository, git } from "../core/git.js";
import { jcs, sha256, ulid } from "../core/hash.js";
import { fail, type Finding } from "../core/output.js";
import { validate } from "../core/schema.js";
import { eventFinding } from "../kernel/events.js";
import { loadPolicy } from "../policy/index.js";
import type { IntakeDisposition, Packet } from "../types/generated.js";

export const dispositions = ["admitted", "linked", "deferred", "rejected", "already-resolved"] as const;
type Disposition = typeof dispositions[number];

export type IntakeStatus = {
  request: string;
  state: "unknown" | "pending" | "conflict" | Disposition;
  effective: IntakeDisposition | null;
  heads: string[];
  /** A head recorded here that is not on the default branch yet, so it does not count. */
  draft?: { id: string; disposition: Disposition; conflicts?: true };
  /** Set when this clone cannot tell which branch is the default one; nothing is effective then. */
  default_branch?: "unknown";
  /** Records of the same source under another request ID, as after the repository address changed. */
  other_requests?: string[];
};
export type IntakeInput = {
  source: string;
  disposition: string;
  reason: string;
  work?: string;
  resolution?: string;
  reviewAfter?: string;
  supersedes?: string[];
};
export type IntakeResult = IntakeStatus & { events: string[] };

const requestPattern = /^sha256:[a-f0-9]{64}$/;
const eventPath = /^intake\/[a-f0-9]{64}\/events\/[0-7][0-9A-HJKMNP-TV-Z]{25}\.json$/;
/** Shapes of real credentials. Ordinary words such as "token" are not one. */
const credential = /gh[pousr]_[A-Za-z0-9]{8,}|github_pat_\w{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|sk-[A-Za-z0-9_-]{16,}|[sr]k_(?:live|test)_[A-Za-z0-9]{8,}|npm_[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]{16,}\.|:\/\/[^/\s]*@|\bbearer\s+\S{8,}|(?:password|passwd|secret|token|api[-_]?key|authorization)\s*[:=]\s*\S/i;

function usage(words: string, fix = "Run tenet intake --help."): Finding {
  return fail("TN-USAGE-WORK", words, fix);
}

function reference(name: string, value: string): string {
  if (!/^[^\s\p{Cc}]{1,256}$/u.test(value) || credential.test(value)) {
    throw usage(`${name} must be a short reference without spaces or credentials.`, "Name the request by its identifier, not its text.");
  }
  return value;
}

/** True for a request record, which may wait uncommitted while other work starts. */
export function isIntakeRecord(records: string, item: string): boolean {
  return item.startsWith(records + "/") && eventPath.test(item.slice(records.length + 1));
}

export function validRequestId(value: string): boolean {
  return requestPattern.test(value);
}

export async function requestId(cwd: string, source: string): Promise<string> {
  reference("--source", source);
  const policy = await loadPolicy({ cwd });
  const repository = await forgeRepository(cwd) ?? policy.health?.integration_anchor?.repository?.toLowerCase();
  if (!repository) {
    throw usage("This repository has no repository identity, so a request cannot be recorded.",
      "Add the forge address as the origin remote, then run the command again.");
  }
  return "sha256:" + sha256(jcs({ repository, source }));
}

async function recordsDirectory(cwd: string): Promise<string> {
  return (await loadPolicy({ cwd })).paths.records.replaceAll("\\", "/").replace(/\/+$/, "");
}

async function names(directory: string): Promise<string[]> {
  return readdir(directory).then((found) => found.sort(), (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
}

function parseEvent(file: string, text: string, request: string): IntakeDisposition {
  let value: unknown;
  try { value = JSON.parse(text); }
  catch { throw eventFinding(file, "intake-disposition", ""); }
  const checked = validate("intake-disposition", value, { propertyPointers: true });
  if (!checked.ok) throw eventFinding(file, "intake-disposition", checked.errors[0]?.pointer ?? "");
  const event = value as IntakeDisposition;
  if (file.slice(file.lastIndexOf("/") + 1) !== event.id + ".json") throw eventFinding(file, "intake-disposition", "/id");
  if (event.data.request !== request) throw eventFinding(file, "intake-disposition", "/data/request");
  return event;
}

type Stream = { events: IntakeDisposition[]; published: Set<string>; tip: string | undefined };

async function defaultBranch(cwd: string): Promise<string | undefined> {
  return authoritativeBranch(cwd, (await loadPolicy({ cwd })).health?.integration_anchor?.default_branch);
}

/** One request's events: the default branch's together with this checkout's. */
async function stream(cwd: string, records: string, request: string): Promise<Stream> {
  const relative = `${records}/intake/${request.slice("sha256:".length)}/events`;
  const events = new Map<string, IntakeDisposition>();
  const tip = await defaultBranch(cwd);
  if (tip) {
    const listed = await git(["ls-tree", "-r", "--name-only", "-z", tip, "--", relative + "/"], { cwd });
    const files = listed.split("\0").filter((item) => item.endsWith(".json"));
    for (const [file, bytes] of await catFileBatch(tip, files, { cwd })) {
      const event = parseEvent(file, bytes.toString("utf8"), request);
      events.set(event.id, event);
    }
  }
  const published = new Set(events.keys());
  for (const name of (await names(path.join(cwd, ...relative.split("/")))).filter((item) => item.endsWith(".json"))) {
    const file = `${relative}/${name}`;
    const event = parseEvent(file, await readFile(path.join(cwd, ...file.split("/")), "utf8"), request);
    const merged = events.get(event.id);
    // An event is never edited: a checkout that disagrees with the default branch is damaged.
    if (merged && jcs(merged) !== jcs(event)) throw eventFinding(file, "intake-disposition", "");
    events.set(event.id, event);
  }
  return { events: [...events.values()].sort((a, b) => a.id.localeCompare(b.id)), published, tip };
}

/** Other request IDs holding a record of the same source, as after the repository address changed. */
async function otherRequests(cwd: string, records: string, request: string, source: string, tip?: string): Promise<string[]> {
  const found = new Set<string>();
  const note = (text: string) => {
    try {
      const data = (JSON.parse(text) as { data?: { source?: unknown; request?: unknown } }).data;
      if (data?.source === source && typeof data.request === "string" && data.request !== request &&
          validRequestId(data.request)) found.add(data.request);
    } catch { /* a damaged record of another request is reported when that request is read */ }
  };
  const directory = `${records}/intake`;
  for (const folder of await names(path.join(cwd, ...directory.split("/")))) {
    const events = path.join(cwd, ...directory.split("/"), folder, "events");
    for (const name of (await names(events)).filter((item) => item.endsWith(".json"))) {
      note(await readFile(path.join(events, name), "utf8"));
    }
  }
  if (tip) {
    const listed = await git(["ls-tree", "-r", "--name-only", "-z", tip, "--", directory + "/"], { cwd });
    const files = listed.split("\0").filter((item) => isIntakeRecord(records, item));
    for (const bytes of (await catFileBatch(tip, files, { cwd })).values()) note(bytes.toString("utf8"));
  }
  return [...found].sort();
}

export type Creation = { work: string; event: string; folder: string; here: boolean };

function creationOf(text: string, request: string, folder: string, here: boolean): Creation | undefined {
  let event: { id?: unknown; type?: unknown; work?: unknown; data?: { request?: unknown } };
  try { event = JSON.parse(text) as typeof event; }
  catch { return undefined; }
  return event?.type === "work.created" && event.data?.request === request &&
      typeof event.id === "string" && typeof event.work === "string"
    ? { work: event.work, event: event.id, folder, here } : undefined;
}

/** Creations that name the request, in this working tree or committed on any branch. */
export async function findCreations(cwd: string, records: string, request: string): Promise<Creation[]> {
  const found = new Map<string, Creation>();
  const prefix = `${records}/packets/`;
  const packets = path.join(cwd, ...records.split("/"), "packets");
  for (const folder of await names(packets)) {
    if (folder.startsWith(".")) continue;
    for (const name of await names(path.join(packets, folder, "events"))) {
      const made = creationOf(await readFile(path.join(packets, folder, "events", name), "utf8"), request, folder, true);
      if (made) found.set(made.event, made);
    }
  }
  const refs = (await git(["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"], { cwd }))
    .split(/\r?\n/).filter(Boolean);
  if (refs.length) {
    // Exit 1 means no file on any branch mentions the request.
    const listed = await git(["grep", "-l", "-z", "-F", "-e", request, ...refs, "--", prefix], { cwd })
      .catch((error: { code?: unknown }) => {
        if (error.code === 1) return "";
        throw error;
      });
    for (const item of listed.split("\0").filter(Boolean)) {
      const file = item.slice(item.indexOf(":") + 1);
      const folder = file.slice(prefix.length).split("/")[0] ?? "";
      const made = creationOf(await git(["show", item], { cwd }), request, folder, false);
      if (made && !found.has(made.event)) found.set(made.event, made);
    }
  }
  return [...found.values()];
}

/** The work a `linked` or `already-resolved` entry names, by alias, here or on a branch. */
async function existingWork(cwd: string, records: string, work: string): Promise<boolean> {
  if (!/^CP-(?:\d{4}|[0-9A-HJKMNP-TV-Z]{6,52})$/.test(work)) return false;
  const packets = path.join(cwd, ...records.split("/"), "packets");
  for (const folder of await names(packets)) {
    if (folder !== work && !folder.startsWith(work + "-")) continue;
    const text = await readFile(path.join(packets, folder, "packet.yaml"), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    if (text && (parse(text) as Packet | null)?.id === work) return true;
  }
  const refs = (await git(["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"], { cwd }))
    .split(/\r?\n/).filter((ref) => ref.includes(`/tenet/${work}-`));
  for (const ref of refs) {
    const folder = ref.slice(ref.indexOf("/tenet/") + "/tenet/".length);
    const present = await git(["cat-file", "-e", `${ref}:${records}/packets/${folder}/packet.yaml`], { cwd })
      .then(() => true, () => false);
    if (present) return true;
  }
  return false;
}

function headsOf(events: IntakeDisposition[]): IntakeDisposition[] {
  const replaced = new Set(events.flatMap((event) => event.prev));
  return events.filter((event) => !replaced.has(event.id));
}

type Decided = Pick<IntakeStatus, "state" | "effective">;

async function decided(cwd: string, records: string, request: string, head: IntakeDisposition): Promise<Decided> {
  if (head.data.disposition === "admitted") {
    const created = await findCreations(cwd, records, request);
    const [only] = created;
    if (created.length > 1) return { state: "conflict", effective: null };
    if (!only || !("work_created_event" in head.data) || only.event !== head.data.work_created_event ||
        only.work !== head.data.work) return { state: "pending", effective: null };
  }
  return { state: head.data.disposition, effective: head };
}

async function status(
  cwd: string, records: string, request: string, { events, published, tip }: Stream,
): Promise<IntakeStatus> {
  const heads = headsOf(events);
  const base = {
    request, effective: null, heads: heads.map(({ id }) => id).sort(),
    ...(tip ? {} : { default_branch: "unknown" as const }),
  };
  const [head] = heads;
  if (!head) {
    return { ...base, state: (await findCreations(cwd, records, request)).length ? "pending" : "unknown" };
  }
  // Without the default branch, a committed record can be neither counted nor called a draft.
  if (!tip) return { ...base, state: "unknown" };
  // Only the default branch's records count. Anything else here is a draft beside them.
  const merged = headsOf(events.filter((event) => published.has(event.id)));
  const unmerged = heads.find((event) => !published.has(event.id));
  const draft = unmerged ? { draft: {
    id: unmerged.id, disposition: unmerged.data.disposition, ...(heads.length > 1 ? { conflicts: true as const } : {}),
  } } : {};
  // With nothing merged, competing drafts are still a conflict; a merged decision stands despite a draft.
  if (merged.length > 1 || (!merged.length && heads.length > 1)) return { ...base, state: "conflict", ...draft };
  const [standing] = merged;
  return { ...base, ...(standing ? await decided(cwd, records, request, standing) : { state: "pending" as const }), ...draft };
}

/** The status, with a warning where the source is also recorded under another request ID. */
async function reported(
  cwd: string, records: string, request: string, source: string, found: Stream,
): Promise<IntakeStatus> {
  const current = await status(cwd, records, request, found);
  const others = await otherRequests(cwd, records, request, source, found.tip);
  return others.length ? { ...current, other_requests: others } : current;
}

export async function intakeStatus(cwd: string, source: string): Promise<IntakeStatus> {
  const request = await requestId(cwd, source);
  const records = await recordsDirectory(cwd);
  return reported(cwd, records, request, source, await stream(cwd, records, request));
}

function same(left: unknown, right: unknown): boolean {
  return jcs(left) === jcs(right);
}

/** Append one disposition. The caller holds the new-work lock. */
export async function appendDisposition(
  cwd: string, input: IntakeInput, by: string, now: Date,
): Promise<{ result: IntakeResult; duplicate?: string }> {
  const disposition = dispositions.find((value) => value === input.disposition);
  if (!disposition) throw usage(`--disposition must be one of ${dispositions.join(", ")}.`);
  const reason = input.reason;
  if (!reason.trim() || reason.length > 256 || /[\p{Cc}\u2028\u2029]/u.test(reason) || credential.test(reason)) {
    throw usage("--reason must be one line of at most 256 characters, without credentials.");
  }
  const work = input.work;
  const takesWork = disposition === "admitted" || disposition === "linked" || disposition === "already-resolved";
  if (work !== undefined && !takesWork) throw usage(`--work does not belong to ${disposition}.`);
  if (input.resolution !== undefined && disposition !== "already-resolved") {
    throw usage("--resolution belongs only to already-resolved.");
  }
  if (input.reviewAfter !== undefined && disposition !== "deferred") {
    throw usage("--review-after belongs only to deferred.");
  }
  if (disposition === "deferred" && input.reviewAfter === undefined) {
    throw usage("deferred needs --review-after <UTC time>.", "Pass a time such as 2027-01-31T00:00:00Z.");
  }
  if ((disposition === "admitted" || disposition === "linked") && work === undefined) {
    throw usage(`${disposition} needs --work <alias>.`);
  }
  if (disposition === "already-resolved" && (work === undefined) === (input.resolution === undefined)) {
    throw usage("already-resolved needs either --work <alias> or --resolution <reference>.");
  }
  const resolution = input.resolution === undefined ? undefined : reference("--resolution", input.resolution);

  const request = await requestId(cwd, input.source);
  const records = await recordsDirectory(cwd);
  const found = await stream(cwd, records, request);
  const { events } = found;
  const prev = [...new Set(input.supersedes ?? [])].sort();

  let createdEvent: string | undefined;
  if (disposition === "admitted") {
    const earlier = events.find((event) => event.data.disposition === "admitted" && "work" in event.data && event.data.work !== work);
    if (earlier && "work" in earlier.data) {
      throw usage(`This request already admitted ${earlier.data.work}; only one work item may be admitted for it.`,
        "Record linked for other work.");
    }
    const created = await findCreations(cwd, records, request);
    const [only] = created;
    if (created.length > 1) {
      throw usage(`More than one work item was created for this request: ${created.map((item) => item.work).join(", ")}.`,
        "Keep one creation before admitting the request.");
    }
    if (only?.work === work) createdEvent = only?.event;
    else if (only || await existingWork(cwd, records, work ?? "")) {
      throw usage(`${work} was not created for this request, so it cannot be admitted; it can only be linked.`,
        `Record linked for existing work, or create work with tenet new --request ${request}.`);
    } else {
      return { result: { ...await reported(cwd, records, request, input.source, found), state: "pending", effective: null, events: [] } };
    }
  } else if (work !== undefined && !await existingWork(cwd, records, work)) {
    throw usage(`Work ${work} does not exist here.`, "Name existing work by its alias.");
  }

  const data = {
    request, source: input.source, disposition, reason,
    ...(work !== undefined ? { work } : {}),
    ...(createdEvent !== undefined ? { work_created_event: createdEvent } : {}),
    ...(input.reviewAfter !== undefined ? { review_after: input.reviewAfter } : {}),
    ...(resolution !== undefined ? { resolution } : {}),
  };
  const current = await reported(cwd, records, request, input.source, found);
  const named = (event: IntakeDisposition) => same([...event.prev].sort(), prev);
  const heads = headsOf(events);
  // A repeat is the same event, predecessors included, or a retry of the current head. A lookalike of an older
  // decision is a new decision and must say what it replaces.
  const delivered = events.find((event) => same(event.data, data) &&
    (prev.length ? named(event) : heads.length === 1 && heads[0] === event));
  if (delivered) return { result: { ...current, events: [] }, duplicate: delivered.id };

  if (!same(current.heads, prev)) {
    throw usage(current.heads.length
      ? `This request already has a disposition; name what you replace with --supersedes ${current.heads.join(" ")}.`
      : "This request has no disposition to supersede.");
  }
  const id = ulid(now);
  const event = {
    id, prev, type: "intake.disposition", time: now.toISOString().replace(/\.\d{3}Z$/, "Z"), by, data,
  } as IntakeDisposition;
  const checked = validate("intake-disposition", event);
  if (!checked.ok) {
    throw usage(checked.errors.some(({ pointer }) => pointer === "/data/review_after")
      ? "--review-after must be a real UTC time such as 2027-01-31T00:00:00Z."
      : "The disposition is not valid.");
  }
  const file = path.join(cwd, ...records.split("/"), "intake", request.slice("sha256:".length), "events", id + ".json");
  await writeAtomic(file, JSON.stringify(event, null, 2) + "\n");
  const written = await reported(cwd, records, request, input.source, { ...found, events: [...events, event] });
  return { result: { ...written, events: [id] } };
}
