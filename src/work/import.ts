import { lstat, readFile, readdir, rm, rmdir } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { writeAtomic } from "../core/fs.js";
import { git } from "../core/git.js";
import { sha256 } from "../core/hash.js";
import { loadPolicy } from "../policy/index.js";
import {
  type ImportFormat, type ImportItem, type ImportSkip, type ImportSource, importFinding, readImport,
} from "./import-read.js";
import { workNew } from "./operations.js";
import { selectedWork, updatePacket } from "./records.js";

export type { ImportFormat, ImportSkip, ImportSource } from "./import-read.js";

export type ImportResult = {
  source: string;
  imported: Array<{ title: string; work: string; source: ImportSource }>;
  skipped: ImportSkip[];
  /** For each created item, the files that hold its source bytes. */
  round_trip: Array<{ work: string; files: string[] }>;
  dry_run: boolean;
  /** Set when packets were written: the branch left checked out, with nothing committed. */
  branch?: string;
};

type Known = Map<string, Set<string>>;
const key = (source: ImportSource) => `${source.kind}\0${source.id}`;

async function optional(cwd: string, args: string[]): Promise<string> {
  return git(args, { cwd }).then((value) => value.trim(), () => "");
}

function remember(known: Known, text: string): void {
  let source: Partial<ImportSource> | undefined;
  try {
    source = (parse(text) as { "x-source"?: ImportSource } | null)?.["x-source"];
  } catch {
    return;
  }
  if (!source?.kind || !source.id || !source.sha256) return;
  const id = key(source as ImportSource);
  known.set(id, (known.get(id) ?? new Set()).add(source.sha256));
}

/** Sources already imported: in this checkout and committed on any branch. */
async function knownSources(cwd: string, records: string): Promise<Known> {
  const known: Known = new Map();
  const packets = path.join(cwd, ...records.split("/"), "packets");
  for (const name of await readdir(packets).catch(() => [] as string[])) {
    remember(known, await readFile(path.join(packets, name, "packet.yaml"), "utf8").catch(() => ""));
  }
  const commits = new Set((await optional(cwd, ["for-each-ref", "--format=%(objectname)", "refs/heads/", "refs/remotes/"])).split(/\s+/).filter(Boolean));
  const blobs = new Set<string>();
  for (const commit of commits) {
    const listed = await optional(cwd, ["ls-tree", "-r", "-z", commit, "--", `${records}/packets`]);
    for (const entry of listed.split("\0")) {
      const match = /^\d+ blob ([0-9a-f]+)\t.*\/packet\.yaml$/s.exec(entry);
      if (match?.[1]) blobs.add(match[1]);
    }
  }
  for (const blob of blobs) remember(known, await optional(cwd, ["cat-file", "blob", blob]));
  return known;
}

/** Imported packets still untracked here: the next branch switch would carry them along. */
async function uncommittedImports(cwd: string, records: string): Promise<string[]> {
  const listed = await git(["status", "--porcelain", "-z", "--untracked-files=all", "--", `${records}/packets`], { cwd });
  const found: string[] = [];
  for (const entry of listed.split("\0")) {
    if (!entry.startsWith("?? ") || !entry.endsWith("/packet.yaml")) continue;
    const known: Known = new Map();
    remember(known, await readFile(path.join(cwd, entry.slice(3)), "utf8").catch(() => ""));
    if (known.size) found.push(entry.slice(3, -"/packet.yaml".length));
  }
  return found;
}

/** Decides every item before anything is written. */
function plan(items: ImportItem[], known: Known, skipped: ImportSkip[]): ImportItem[] {
  const create: ImportItem[] = [];
  const planned = new Map<string, string>();
  for (const item of items) {
    const { source, title } = item;
    const earlier = planned.get(key(source));
    const stored = known.get(key(source));
    const old = earlier ?? (stored && !stored.has(source.sha256) ? [...stored][0] : undefined);
    if (old && old !== source.sha256) {
      throw importFinding(
        "TN-WORK-STALE",
        `Imported source changed: ${source.id} was ${old} and is now ${source.sha256}. Nothing was written.`,
        "Keep the existing item, or decide by hand how to take the change.",
      );
    }
    if (stored) skipped.push({ reason: "unchanged", title, source });
    else if (earlier) skipped.push({ reason: "duplicate", title, source });
    else create.push(item);
    planned.set(key(source), source.sha256);
  }
  return create;
}

/** The name given to `tenet new`: imported text must not reach the files it writes. */
function neutralTitle(source: ImportSource): { title: string; mark: string } {
  const mark = sha256(key(source)).slice(0, 12);
  return { title: `Imported ${source.kind} ${mark}`, mark };
}

async function exists(filename: string): Promise<boolean> {
  return lstat(filename).then(() => true, () => false);
}

type Before = { head: string; branch: boolean; branches: Set<string>; packets: Set<string>; folders: string[] };

async function snapshot(cwd: string, records: string): Promise<Before> {
  const current = await optional(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]);
  const wanted = [`${records}/packets`, records, ".tenet/runs/new", ".tenet/runs", ".tenet"];
  const folders: string[] = [];
  for (const folder of wanted) if (!await exists(path.join(cwd, folder))) folders.push(folder);
  return {
    head: current || await optional(cwd, ["rev-parse", "HEAD"]),
    branch: Boolean(current),
    branches: new Set((await optional(cwd, ["for-each-ref", "--format=%(refname:short)", "refs/heads/"])).split(/\r?\n/)),
    packets: new Set(await readdir(path.join(cwd, records, "packets")).catch(() => [])),
    folders,
  };
}

/** Removes only what carries the mark of an item of this run and was not there before. */
async function undo(cwd: string, records: string, before: Before, marks: string[]): Promise<void> {
  const ours = (name: string) => marks.some((mark) => name.includes(mark));
  const packets = path.join(cwd, records, "packets");
  for (const name of await readdir(packets).catch(() => [] as string[])) {
    if (!before.packets.has(name) && ours(name)) await rm(path.join(packets, name), { recursive: true, force: true });
  }
  const intents = path.join(cwd, ".tenet", "runs", "new");
  for (const name of await readdir(intents).catch(() => [] as string[])) {
    const text = await readFile(path.join(intents, name), "utf8").catch(() => "");
    if (name.endsWith(".json") && marks.some((mark) => text.includes(mark))) await rm(path.join(intents, name), { force: true });
  }
  await git(["switch", ...(before.branch ? [] : ["--detach"]), before.head], { cwd });
  const branches = (await optional(cwd, ["for-each-ref", "--format=%(refname:short)", "refs/heads/tenet/"])).split(/\r?\n/);
  for (const name of branches) {
    if (name && !before.branches.has(name) && ours(name)) await git(["branch", "-D", name], { cwd });
  }
  for (const folder of before.folders) await rmdir(path.join(cwd, folder)).catch(() => undefined);
}

async function createItem(cwd: string, item: ImportItem, chosen: string, now?: () => Date): Promise<{ work: string; files: string[] }> {
  const created = await workNew(
    { title: neutralTitle(item.source).title, type: "feature", workType: "import", lane: "careful", allowedDirty: [chosen], rerun: "tenet import" },
    { cwd, ...(now ? { now } : {}) },
  );
  const alias = created.result.work?.alias;
  if (!alias || created.findings.some((found) => found.code === "TN-WORK-DUPLICATE")) {
    throw importFinding("TN-WORK-EXISTS", `A branch from an earlier, unfinished import of ${item.source.id} exists.`, "Remove that branch and import again.");
  }
  const identity = await selectedWork(cwd, alias);
  await updatePacket(identity, (document) => {
    document.setIn(["title"], item.title);
    document.setIn(["source"], item.source.url ?? item.source.path ?? item.source.id);
    document.setIn(["x-source"], item.source);
  });
  const files: string[] = [];
  for (const file of item.files) {
    const target = path.join(identity.directory, ...file.name.split("/"));
    await writeAtomic(target, file.bytes);
    files.push(path.relative(cwd, target).replaceAll("\\", "/"));
  }
  return { work: alias, files };
}

export async function importSource(
  cwd: string,
  input: string,
  options: { format?: ImportFormat | undefined; dryRun?: boolean | undefined; now?: () => Date } = {},
): Promise<ImportResult> {
  const root = path.resolve(cwd);
  const policy = await loadPolicy({ cwd: root });
  const records = policy.paths.records.replaceAll("\\", "/").replace(/\/+$/, "");
  const source = await readImport(root, input, records, options.format);
  const skipped = [...source.skipped];
  const create = plan(source.items, await knownSources(root, records), skipped);
  const result: ImportResult = { source: source.path, imported: [], skipped, round_trip: [], dry_run: options.dryRun === true };
  if (options.dryRun) {
    result.imported = create.map((item) => ({ title: item.title, work: "(dry-run)", source: item.source }));
    return result;
  }
  if (!create.length) return result;
  // `tenet new` would refuse here too, but it names a --base option that import does not have.
  if (!await optional(root, ["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"])) {
    const origin = await optional(root, ["remote", "get-url", "origin"]);
    throw importFinding(
      "TN-USAGE-WORK",
      origin
        ? "No default base branch is available. Nothing was written."
        : "Import needs an origin remote to find the default branch. Nothing was written.",
      origin
        ? "Run git remote set-head origin --auto, then import again."
        : "Run git remote add origin <address>, git fetch origin and git remote set-head origin --auto, then import again. --dry-run works without origin.",
    );
  }
  const waiting = await uncommittedImports(root, records);
  if (waiting.length) {
    throw importFinding(
      "TN-WORK-STALE",
      `An earlier import is not committed: ${waiting.join(", ")}. Nothing was written.`,
      "Commit it, switch to the branch you want to import from, then run tenet import again.",
    );
  }
  const before = await snapshot(root, records);
  try {
    for (const item of create) {
      const made = await createItem(root, item, source.path, options.now);
      result.imported.push({ title: item.title, work: made.work, source: item.source });
      result.round_trip.push(made);
    }
  } catch (error) {
    await undo(root, records, before, create.map((item) => neutralTitle(item.source).mark));
    throw error;
  }
  result.branch = await optional(root, ["symbolic-ref", "--short", "-q", "HEAD"]);
  return result;
}
