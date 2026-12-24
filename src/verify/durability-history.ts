import { spawn } from "node:child_process";
import {
  catFileBatch as readBatch, git as runGit, gitEnvironment, readBlobsById as readBlobs, readRawTree as readTree, type GitOptions,
} from "../core/git.js";
import { validate } from "../core/schema.js";
import { replayWorkGraph } from "../kernel/reduce.js";
import { jcs, sha256 } from "../core/hash.js";
import { match } from "../policy/selectors.js";
import type { Selector } from "../policy/types.js";
import type { Event } from "../types/generated.js";
import { advanceDurability, emptyDurabilityState, inverseDurabilityPatch, type DurabilityHistory, type DurabilityState } from "./durability.js";

/** This view never uses the network, so none of its Git readers may fetch. Other commands rely on fetching. */
const offline = <T extends GitOptions>(options: T): T => ({ ...options, env: gitEnvironment(options.env) });
const git = (args: string[], options: GitOptions) => runGit(args, offline(options));
const readRawTree = (oid: string, options: GitOptions) => readTree(oid, offline(options));
const readBlobsById: typeof readBlobs = (ids, options = {}) => readBlobs(ids, offline(options));
const catFileBatch: typeof readBatch = (revision, names, options = {}) => readBatch(revision, names, offline(options));

export type DurabilityHistoryOptions = {
  cwd?: string; head?: string; pageSize?: number;
  /** Compatibility only: a stored state never seeds a recount. */
  state?: DurabilityState | null;
  asOf?: string | Date;
  evidenceCommits?: readonly string[];
  paths?: readonly Selector[];
  onMatch?: () => void;
  maxBytes?: number;
  maxMs?: number;
};

function logical(text: Buffer): number {
  if (!text.length) return 0;
  let lines = 1;
  for (let index = 0; index < text.length; index++) if (text[index] === 10 || text[index] === 13 && text[index + 1] !== 10) lines++;
  return text.at(-1) === 10 || text.at(-1) === 13 ? lines - 1 : lines;
}

const matches = (name: string, paths: readonly Selector[]) => paths.some((selector) => match(selector, name));

export async function durabilityScopeHasHistory(cwd: string, paths: readonly Selector[], options: Pick<DurabilityHistoryOptions, "maxBytes" | "maxMs"> = {}): Promise<boolean | null> {
  const budget = historyBudget(options);
  try {
    const names = await gitData(["log", "--first-parent", "--diff-merges=first-parent", "--no-renames",
      "--format=", "--name-only", "-z", "HEAD", "--"], cwd, budget);
    return names.toString("utf8").split("\0").some((name) => name.length > 0 && matches(name, paths));
  } catch (error) {
    if (error instanceof HistoryUnavailable) return null;
    throw error;
  }
}

async function pathChanges(cwd: string, parent: string | null, commit: string, selectors: readonly Selector[], onMatch?: () => void): Promise<NonNullable<DurabilityHistory["paths"]>> {
  const paths: NonNullable<DurabilityHistory["paths"]> = {};
  const current = await readRawTree(commit, { cwd });
  const old = parent ? await readRawTree(parent, { cwd }) : [];
  const oldBy = new Map(old.map((entry) => [entry.path.toString("utf8"), entry]));
  const currentBy = new Map(current.map((entry) => [entry.path.toString("utf8"), entry]));
  const names = new Set([...oldBy.keys(), ...currentBy.keys()]);
  const renames = new Map<string, string>();
  if (parent) {
    const found = (await git(["diff", "--name-status", "-z", "-M50%", parent, commit, "--"], { cwd })).split("\0");
    for (let index = 0; index < found.length; index++) {
      const status = found[index];
      if (status?.startsWith("R")) {
        const from = found[index + 1], to = found[index + 2];
        if (from && to) renames.set(to, from);
        index += 2;
      } else if (status) index++;
    }
  }
  const blobs = await readBlobsById([...old, ...current].filter((entry) => entry.type === "blob" && entry.mode !== "160000")
    .map((entry) => entry.oid), { cwd });
  const diff = parent ? (await git(["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--text", "-M50%", "--unified=0",
    parent, commit, "--"], { cwd })) : "";
  const hunks = new Map<string, Array<{ oldStart: number; oldCount: number; newStart: number; newCount: number }>>();
  let file = "";
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ b/")) { file = line.slice(6); continue; }
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (match && file) {
      const list = hunks.get(file) ?? [];
      list.push({ oldStart: Number(match[1]), oldCount: Number(match[2] ?? 1), newStart: Number(match[3]), newCount: Number(match[4] ?? 1) });
      hunks.set(file, list);
    }
  }
  for (const name of names) {
    const before = oldBy.get(name), after = currentBy.get(name);
    const rename = renames.get(name);
    if (rename && !before) {
      if (!matches(name, selectors)) continue;
      onMatch?.();
      const oldRelevant = matches(rename, selectors);
      const original = oldBy.get(rename);
      const originalText = oldRelevant && original ? blobs.get(original.oid) : undefined;
      const newText = after?.type === "blob" ? blobs.get(after.oid) : undefined;
      const renameHunks = hunks.get(name);
      if (newText?.includes(0) || originalText?.includes(0)) { paths[name] = { binary: true }; continue; }
      if ((originalText && logical(originalText) > 20_000) || (newText && logical(newText) > 20_000)) { paths[name] = { oversized: true }; continue; }
      paths[name] = { old: oldRelevant ? originalText?.toString("utf8") ?? null : null, current: newText?.toString("utf8") ?? null,
        ...(oldRelevant ? { renamed_from: rename } : {}), ...(renameHunks ? { hunks: renameHunks } : {}) };
      continue;
    }
    if ([...renames.values()].includes(name) && !currentBy.has(name)) {
      const target = [...renames.entries()].find(([, old]) => old === name)?.[0];
      if (!matches(name, selectors) || target && matches(target, selectors)) continue;
      onMatch?.();
      const oldText = before?.type === "blob" ? blobs.get(before.oid) : undefined;
      if (oldText?.includes(0)) { paths[name] = { binary: true }; continue; }
      if (oldText && logical(oldText) > 20_000) { paths[name] = { oversized: true }; continue; }
      paths[name] = { old: oldText?.toString("utf8") ?? null, current: null };
      continue;
    }
    if (!matches(name, selectors)) continue;
    onMatch?.();
    if (before?.oid === after?.oid) continue;
    const oldText = before?.type === "blob" ? blobs.get(before.oid) : undefined;
    const newText = after?.type === "blob" ? blobs.get(after.oid) : undefined;
    if (after && after.type !== "blob" || before && before.type !== "blob") continue;
    const oversized = (oldText && logical(oldText) > 20_000) || (newText && logical(newText) > 20_000);
    if (oversized) { paths[name] = { oversized: true }; continue; }
    const binary = oldText?.includes(0) || newText?.includes(0);
    if (binary) { paths[name] = { binary: true }; continue; }
    const found = hunks.get(name);
    paths[name] = { old: oldText?.toString("utf8") ?? null, current: newText?.toString("utf8") ?? null,
      ...(found ? { hunks: found } : {}) };
  }
  return paths;
}

export async function readDurabilityHistorySlow(options: DurabilityHistoryOptions = {}): Promise<DurabilityState> {
  const cwd = options.cwd ?? process.cwd();
  const selectors = options.paths ?? ["**"];
  const head = options.head ?? (await git(["rev-parse", "HEAD"], { cwd })).trim();
  let next = emptyDurabilityState();
  const revisions = (await git(["rev-list", "--first-parent", "--reverse", head], { cwd }))
    .trim().split(/\r?\n/).filter(Boolean);
  const shallow = (await git(["rev-parse", "--is-shallow-repository"], { cwd })).trim() === "true";
  const boundary = shallow ? revisions[0] : undefined;
  const size = options.pageSize ?? 250;
  if (size < 1 || size > 250) throw new Error("durability history page size must be 1 through 250");
  for (let index = 0; index < revisions.length; index += size) {
    const page = revisions.slice(index, index + size);
    for (const commit of page) {
      const info = (await git(["show", "-s", "--format=%P%n%ct%n%B", commit], { cwd })).split("\n");
      const parent = info[0]?.split(" ")[0] || null;
      const time = Number(info[1]);
      if (!Number.isFinite(time)) throw new Error("invalid Git commit time");
      const integrated_at = new Date(time * 1000).toISOString();
      const message = info.slice(2).join("\n");
      if (commit === boundary) {
        next = advanceDurability(next, [{ commit, parent: null, integrated_at, message, paths: {} }]);
        next.gaps.push({ from_commit: null, to_commit: commit, path: null, reason: "lineage-unavailable", uncertain_lines: null });
        continue;
      }
      const paths = await pathChanges(cwd, parent, commit, selectors, options.onMatch);
      const declarations = [...message.matchAll(/^This reverts commit ([a-f0-9]{40,64})\.$/gm)];
      let inverse: DurabilityHistory["inverse"];
      if (declarations.length === 1 && declarations[0]?.[1]) {
        const origin = declarations[0][1];
        const originParents = await git(["rev-list", "-n", "1", "--parents", origin], { cwd }).then((value) => value.trim().split(" "), () => []);
        if (originParents[0] === origin) {
          const original = await pathChanges(cwd, originParents[1] ?? null, origin, selectors, options.onMatch);
          const matched = Object.entries(paths).filter(([name, change]) => {
            const before = original[name] ?? original[change.renamed_from ?? ""];
            return before && inverseDurabilityPatch(before, change);
          }).map(([name]) => name);
          if (matched.length) inverse = { commit: origin, paths: matched };
        }
      }
      next = advanceDurability(next, [{ commit, parent, integrated_at, message, paths, ...(inverse ? { inverse } : {}) }]);
    }
  }
  next.processed_head = head;
  return next;
}

type RawChange = { oldMode: string; newMode: string; oldOid: string; newOid: string; status: string; oldPath: string; newPath: string };
type Hunk = { oldStart: number; oldCount: number; newStart: number; newCount: number };
type LoggedCommit = { commit: string; parent: string | null; integrated_at: string; message: string; changes: RawChange[]; hunks: Map<string, Hunk[]> };

const day = 86_400_000;
const maxHistoryBytes = 52_428_800;
const maxHistoryMs = 120_000;

class HistoryUnavailable extends Error {}
type Budget = { start: number; maxMs: number; maxBytes: number; bytes: number };

function historyBudget(options: DurabilityHistoryOptions): Budget {
  const maxBytes = options.maxBytes ?? maxHistoryBytes, maxMs = options.maxMs ?? maxHistoryMs;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !Number.isSafeInteger(maxMs) || maxMs <= 0) throw new Error("durability history limits must be positive integers");
  return { start: Date.now(), maxMs, maxBytes, bytes: 0 };
}

function checkBudget(budget: Budget): void {
  if (Date.now() - budget.start >= budget.maxMs) throw new HistoryUnavailable("durability history time limit reached");
}

async function gitData(args: string[], cwd: string, budget: Budget, input?: string): Promise<Buffer> {
  checkBudget(budget);
  const child = spawn("git", ["-c", "core.quotepath=false", ...args],
    { cwd, env: gitEnvironment(), shell: false, windowsHide: true });
  const output: Buffer[] = [];
  let stderr = "", failed: Error | undefined;
  const timer = setTimeout(() => {
    failed = new HistoryUnavailable("durability history time limit reached");
    child.kill();
  }, Math.max(1, budget.maxMs - (Date.now() - budget.start)));
  child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  child.stdout.on("data", (chunk: Buffer) => {
    if (failed) return;
    budget.bytes += chunk.length;
    if (budget.bytes > budget.maxBytes) {
      failed = new HistoryUnavailable("durability history size limit reached");
      child.kill();
      return;
    }
    output.push(chunk);
  });
  child.stdin.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE" && !failed) failed = new HistoryUnavailable(error.message);
  });
  child.stdin.end(input);
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    if (failed) throw failed;
    checkBudget(budget);
    if (code !== 0) throw new HistoryUnavailable(stderr.trim() || `git exited ${code}`);
    return Buffer.concat(output);
  } finally { clearTimeout(timer); }
}

function unavailable(head: string): DurabilityState {
  const state = emptyDurabilityState();
  state.processed_head = head;
  state.gaps.push({ from_commit: null, to_commit: head, path: null, reason: "lineage-unavailable", uncertain_lines: null });
  return state;
}

function gitPath(value: string): string {
  if (!value.startsWith("\"")) return value;
  const bytes: number[] = [];
  const text = value.slice(1, -1);
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (char !== "\\") { bytes.push(...Buffer.from(char)); continue; }
    const escaped = text[++index] ?? "";
    if (/^[0-7]$/.test(escaped)) {
      const octal = escaped + (text.slice(index + 1).match(/^[0-7]{0,2}/)?.[0] ?? "");
      index += octal.length - 1;
      bytes.push(Number.parseInt(octal, 8));
    } else bytes.push(...Buffer.from(({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", "\\": "\\", "\"": "\"" } as Record<string, string>)[escaped] ?? escaped));
  }
  return Buffer.from(bytes).toString("utf8");
}

function patchPath(value: string, prefix: string): string | undefined {
  if (value === "/dev/null") return undefined;
  const decoded = gitPath(value);
  return decoded.startsWith(prefix) ? decoded.slice(prefix.length) : decoded;
}

function patchHunks(data: Buffer): Map<string, Hunk[]> {
  const hunks = new Map<string, Hunk[]>();
  let oldPath: string | undefined, newPath: string | undefined, current: Hunk[] = [];
  const finish = () => {
    if (!current.length) return;
    const name = newPath ?? oldPath;
    if (name) hunks.set(name, current);
  };
  for (const line of data.toString("utf8").split("\n")) {
    if (line.startsWith("diff --git ")) { finish(); oldPath = undefined; newPath = undefined; current = []; continue; }
    if (line.startsWith("--- ")) {
      oldPath = patchPath(line.slice(4), "a/");
    } else if (line.startsWith("+++ ")) {
      newPath = patchPath(line.slice(4), "b/");
    } else {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (match) current.push({ oldStart: Number(match[1]), oldCount: Number(match[2] ?? 1), newStart: Number(match[3]), newCount: Number(match[4] ?? 1) });
      else if (line.startsWith("@@")) throw new HistoryUnavailable("invalid durability Git patch hunk");
    }
  }
  finish();
  return hunks;
}

function parseCommit(data: Buffer, header: { commit: string; parents: string; timestamp: string }): LoggedCommit {
  let offset = 0;
  const changes: RawChange[] = [];
  while (offset < data.length) {
    while (data[offset] === 10 || data[offset] === 0) offset++;
    if (data.subarray(offset, offset + 10).toString("ascii") === "diff --git") break;
    if (offset >= data.length) break;
    if (data[offset] !== 58) throw new HistoryUnavailable("unparsed durability Git raw data");
    const end = data.indexOf(0, offset);
    if (end < 0) throw new HistoryUnavailable("incomplete durability Git raw entry");
    const match = /^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])(?:\d+)?$/.exec(data.toString("ascii", offset, end));
    if (!match) throw new HistoryUnavailable("invalid durability Git raw entry");
    offset = end + 1;
    const name = () => {
      const end = data.indexOf(0, offset);
      if (end <= offset) throw new HistoryUnavailable("incomplete durability Git raw path");
      const value = data.toString("utf8", offset, end);
      offset = end + 1;
      return value;
    };
    const first = name();
    const second = match[5] === "R" || match[5] === "C" ? name() : first;
    changes.push({ oldMode: match[1]!, newMode: match[2]!, oldOid: match[3]!, newOid: match[4]!, status: match[5]!,
      oldPath: first, newPath: second });
  }
  return { commit: header.commit, parent: header.parents.split(" ")[0] || null, integrated_at: new Date(Number(header.timestamp) * 1000).toISOString(),
    message: "", changes, hunks: patchHunks(data.subarray(offset)) };
}

function headerAt(data: Buffer, index: number): { end: number; commit: string; parents: string; timestamp: string } | null {
  if (index !== 0 && data[index - 1] !== 10) return null;
  const field = (offset: number): { value: string; end: number } | null => {
    const end = data.indexOf(0, offset);
    if (end < 0 || end - offset > 65_536) return null;
    return { value: data.toString("ascii", offset, end), end: end + 1 };
  };
  const commit = field(index + 1), parents = commit && field(commit.end), timestamp = parents && field(parents.end);
  if (!commit || !parents || !timestamp || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit.value) ||
    parents.value !== "" && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})(?: (?:[a-f0-9]{40}|[a-f0-9]{64}))*$/.test(parents.value) ||
    !/^-?\d+$/.test(timestamp.value) || !Number.isFinite(Number(timestamp.value))) return null;
  return { end: timestamp.end, commit: commit.value, parents: parents.value, timestamp: timestamp.value };
}

async function logCommits(cwd: string, head: string, expected: readonly string[], budget: Budget, parent?: string): Promise<LoggedCommit[]> {
  const args = ["log", "--first-parent", "--reverse", "--root", "--diff-merges=first-parent",
    "--format=%x00%H%x00%P%x00%ct%x00", "--raw", "-z", "--no-abbrev", "--patch",
    "--no-ext-diff", "--no-textconv", "--no-color", "--text", "-M50%", "--unified=0",
    parent ? `${parent}..${head}` : head];
  const data = await gitData(args, cwd, budget);
  const headers: Array<{ start: number; header: NonNullable<ReturnType<typeof headerAt>> }> = [];
  let offset = 0;
  for (const id of expected) {
    checkBudget(budget);
    const marker = Buffer.from(`\0${id}\0`);
    let found = data.indexOf(marker, offset), header: ReturnType<typeof headerAt> = null;
    while (found >= 0) {
      header = headerAt(data, found);
      if (header) break;
      found = data.indexOf(marker, found + 1);
    }
    if (found < 0 || !header) throw new HistoryUnavailable("incomplete durability Git log header");
    headers.push({ start: found, header });
    offset = header.end;
  }
  return headers.map(({ header }, index) => parseCommit(data.subarray(header.end, headers[index + 1]?.start ?? data.length), header));
}

async function readObjects(cwd: string, ids: Iterable<string>, budget: Budget): Promise<Map<string, { type: string; body: Buffer }>> {
  const hashes = [...new Set(ids)];
  if (!hashes.length) return new Map();
  const data = await gitData(["cat-file", "--batch"], cwd, budget, `${hashes.join("\n")}\n`);
  const objects = new Map<string, { type: string; body: Buffer }>();
  let offset = 0;
  for (const id of hashes) {
    checkBudget(budget);
    const newline = data.indexOf(10, offset);
    if (newline < 0) throw new HistoryUnavailable("incomplete durability Git object header");
    const match = /^([a-f0-9]+) (blob|commit) (\d+)$/.exec(data.toString("ascii", offset, newline));
    if (!match || match[1] !== id || !Number.isSafeInteger(Number(match[3]))) throw new HistoryUnavailable("invalid durability Git object header");
    const start = newline + 1, end = start + Number(match[3]);
    if (end >= data.length || data[end] !== 10) throw new HistoryUnavailable("incomplete durability Git object");
    objects.set(id, { type: match[2]!, body: data.subarray(start, end) });
    offset = end + 1;
  }
  if (offset !== data.length) throw new HistoryUnavailable("unexpected durability Git object data");
  return objects;
}

const oid = (value: string) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value) && !/^0+$/.test(value);

export async function readDurabilityHistory(options: DurabilityHistoryOptions = {}): Promise<DurabilityState> {
  const cwd = options.cwd ?? process.cwd();
  const selectors = options.paths ?? ["**"];
  const head = options.head ?? (await git(["rev-parse", "HEAD"], { cwd })).trim();
  const budget = historyBudget(options);
  const size = options.pageSize ?? 250;
  if (size < 1 || size > 250) throw new Error("durability history page size must be 1 through 250");
  const asOf = options.asOf === undefined ? undefined : typeof options.asOf === "string" ? Date.parse(options.asOf) : options.asOf.getTime();
  const cutoff = asOf === undefined ? undefined : asOf - 60 * day;
  if (cutoff !== undefined && !Number.isFinite(cutoff)) throw new Error("invalid durability as_of");
  const evidence = new Set(options.evidenceCommits ?? []);
  try {
  const shallow = (await gitData(["rev-parse", "--is-shallow-repository"], cwd, budget)).toString("utf8").trim() === "true";
  const boundary = shallow ? (await gitData(["rev-list", "--first-parent", "--max-parents=0", head], cwd, budget)).toString("utf8").trim().split("\n")[0] : undefined;
  let parent: string | undefined, selected: LoggedCommit[];
  const ordered = (await gitData(["rev-list", "--first-parent", "--reverse", "--timestamp", head], cwd, budget)).toString("utf8").trim().split("\n")
      .filter(Boolean).map((line) => {
        const [time, commit] = line.split(" ");
        if (!commit || !Number.isFinite(Number(time))) throw new HistoryUnavailable("invalid durability Git history position");
        return { time: Number(time) * 1000, commit };
      });
  if (cutoff === undefined) selected = await logCommits(cwd, head, ordered.map((item) => item.commit), budget);
  else {
    const end = asOf ?? Number.POSITIVE_INFINITY;
    const index = ordered.findIndex((item) => evidence.has(item.commit) || item.time >= cutoff && item.time <= end);
    if (index < 0) selected = [];
    else {
      parent = ordered[index - 1]?.commit;
      selected = await logCommits(cwd, head, ordered.slice(index).map((item) => item.commit), budget, parent);
    }
  }
  const blobs = new Set<string>();
  for (const commit of selected) {
    if (commit.commit === boundary) continue;
    for (const change of commit.changes) {
      if (!matches(change.newPath, selectors) && !matches(change.oldPath, selectors)) continue;
      options.onMatch?.();
      if (oid(change.oldOid)) blobs.add(change.oldOid);
      if (oid(change.newOid)) blobs.add(change.newOid);
    }
  }
  const objects = await readObjects(cwd, [...selected.map((commit) => commit.commit), ...blobs], budget);
  checkBudget(budget);
  for (const commit of selected) {
    const object = objects.get(commit.commit);
    if (object?.type !== "commit") throw new HistoryUnavailable("missing durability Git commit");
    const separator = object.body.indexOf("\n\n");
    if (separator < 0) throw new HistoryUnavailable("invalid durability Git commit");
    commit.message = object.body.toString("utf8", separator + 2);
  }
  const contents = new Map([...objects].filter(([, object]) => object.type === "blob").map(([id, object]) => [id, object.body]));
  let next = emptyDurabilityState();
  if (boundary && !selected.some((item) => item.commit === boundary)) {
    next.gaps.push({ from_commit: null, to_commit: boundary, path: null, reason: "lineage-unavailable", uncertain_lines: null });
  }
  const steps: DurabilityHistory[] = [];
  for (const commit of selected) {
    if (commit.commit === boundary) {
      steps.push({ commit: commit.commit, parent: null, integrated_at: commit.integrated_at, message: commit.message, paths: {} });
      next.gaps.push({ from_commit: null, to_commit: commit.commit, path: null, reason: "lineage-unavailable", uncertain_lines: null });
      continue;
    }
    const paths: NonNullable<DurabilityHistory["paths"]> = {};
    for (const change of commit.changes) {
      const newRelevant = matches(change.newPath, selectors), oldRelevant = matches(change.oldPath, selectors);
      if (!newRelevant && !oldRelevant) continue;
      if (change.oldMode === "160000" || change.newMode === "160000") continue;
      const name = change.status === "D" || change.status === "R" && !newRelevant ? change.oldPath : change.newPath;
      if (change.oldOid === change.newOid && change.oldPath === change.newPath) continue;
      const old = oid(change.oldOid) ? contents.get(change.oldOid) : undefined;
      const current = oid(change.newOid) ? contents.get(change.newOid) : undefined;
      if (old && logical(old) > 20_000 || current && logical(current) > 20_000) { paths[name] = { oversized: true }; continue; }
      if (old?.includes(0) || current?.includes(0)) { paths[name] = { binary: true }; continue; }
      const hunks = commit.hunks.get(name);
      paths[name] = { old: change.status === "A" || change.status === "R" && !oldRelevant ? null : old?.toString("utf8") ?? null,
        current: change.status === "D" || change.status === "R" && !newRelevant ? null : current?.toString("utf8") ?? null,
        ...(hunks?.length ? { hunks } : {}),
        ...(change.status === "R" && oldRelevant && newRelevant && change.oldPath !== change.newPath ? { renamed_from: change.oldPath } : {}) };
    }
    steps.push({ commit: commit.commit, parent: commit.parent, integrated_at: commit.integrated_at, message: commit.message, paths });
  }
  next = advanceDurability(next, steps);
  checkBudget(budget);
  next.processed_head = head;
  return next;
  } catch (error) {
    if (error instanceof HistoryUnavailable) return unavailable(head);
    throw error;
  }
}

export async function durabilityInputs(cwd: string): Promise<{
  integrations: Array<{ commit: string; work_id?: string | null; integrated_at: string | null; revision?: string; accepted?: boolean; supersedes?: string | null }>;
  attribution: Array<{ commit: string; work_id?: string | null; agent_definition: string | null; work_type?: string | null; revision: string; supersedes?: string | null; accepted?: boolean }>;
}> {
  const tip = await git(["rev-parse", "--verify", "--quiet", "refs/tenet/records"], { cwd }).then((value) => value.trim(), () => "");
  if (!tip) return { integrations: [], attribution: [] };
  const names = await git(["ls-tree", "-r", "--name-only", tip, "--", "works/", "attribution/"], { cwd })
    .then((value) => value.split("\n").filter(Boolean), () => []);
  const integrations: Awaited<ReturnType<typeof durabilityInputs>>["integrations"] = [];
  const attribution: Awaited<ReturnType<typeof durabilityInputs>>["attribution"] = [];
  const groups = new Map<string, Event[]>();
  for (const name of names.filter((name) => /^works\/[^/]+\/events\/[^/]+\.json$/.test(name))) {
    const raw = await git(["show", `${tip}:${name}`], { cwd });
    let event: unknown;
    try { event = JSON.parse(raw); } catch { continue; }
    if (!validate("event", event).ok) continue;
    const valid = event as Event;
    const work = name.split("/")[1];
    if (!work || valid.work !== work || name !== `works/${work}/events/${valid.id}.json`) continue;
    const list = groups.get(work) ?? [];
    list.push(valid);
    groups.set(work, list);
  }
  for (const [work, events] of groups) {
    const replayed = replayWorkGraph(events, work, {}, new Date().toISOString());
    const applied = new Set(replayed.applied);
    for (const event of events) {
      const data = event.data ?? {};
      if (!applied.has(event.id) || data.accepted !== true) continue;
      const commit = typeof data.commit === "string" ? data.commit : typeof data.integration_commit === "string" ? data.integration_commit : null;
      if (!commit) continue;
      if (event.type === "work.integrated") {
        integrations.push({ commit, work_id: event.work, integrated_at: typeof data.integrated_at === "string" ? data.integrated_at : null, revision: event.id,
          ...(typeof data.supersedes === "string" ? { supersedes: data.supersedes } : {}), accepted: data.accepted });
      }
    }
  }
  const records = names.filter((name) => /^attribution\/(?:[a-f0-9]{40}|[a-f0-9]{64})\.json$/.test(name));
  if (records.length) {
    const files = await catFileBatch(tip, records, { cwd, allowMissing: true }).catch(() => new Map<string, Buffer>());
    for (const name of records) {
      const raw = files.get(name);
      if (!raw) continue;
      const current = attributionRecord(raw, name);
      if (!current) continue;
      const history = await git(["log", "--format=%H", tip, "--", name], { cwd }).then((value) => value.split("\n").filter(Boolean), () => []);
      const seen = new Set<string>();
      const add = (item: ReturnType<typeof attributionRecord>) => {
        if (!item || seen.has(item.revision)) return;
        seen.add(item.revision);
        attribution.push(item);
      };
      add(current);
      for (const revision of history) {
        const older = await git(["show", `${revision}:${name}`], { cwd }).then((value) => Buffer.from(value), () => undefined);
        if (older) add(attributionRecord(older, name));
      }
    }
  }
  return { integrations, attribution };
}

function attributionRecord(raw: Buffer, name: string): { commit: string; work_id: string; agent_definition: string | null;
  work_type: string | null; revision: string; supersedes: string | null; accepted: true } | null {
  try {
    const value: unknown = JSON.parse(raw.toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const item = value as Record<string, unknown>;
    const commit = name.slice("attribution/".length, -".json".length);
    if (item.schema_version !== 1 || item.integration_commit !== commit || typeof item.work !== "string" ||
      !/^(?:pr-[1-9]\d*|CP-(?:[0-9]{4}|[0-9A-HJKMNP-TV-Z]{6,52}))$/.test(item.work) ||
      item.accepted !== true || typeof item.revision !== "string" || !/^sha256:[a-f0-9]{64}$/.test(item.revision) ||
      item.agent_definition !== null && (typeof item.agent_definition !== "string" || !/^[^@]+@sha256:[a-f0-9]{64}$/.test(item.agent_definition)) ||
      item.work_type !== null && typeof item.work_type !== "string" ||
      item.supersedes !== null && (typeof item.supersedes !== "string" || !/^sha256:[a-f0-9]{64}$/.test(item.supersedes))) return null;
    const { revision, ...payload } = item;
    if (revision !== "sha256:" + sha256(jcs(payload))) return null;
    return { commit, work_id: item.work, agent_definition: item.agent_definition as string | null,
      work_type: item.work_type as string | null, revision, supersedes: item.supersedes as string | null, accepted: true };
  } catch { return null; }
}
