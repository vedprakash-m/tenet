import { lstat, mkdir, readFile, readdir, cp, stat } from "node:fs/promises";
import type { Dirent } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { sha256 } from "../core/hash.js";
import { fail, type Finding } from "../core/output.js";
import { writeAtomic } from "../core/fs.js";
import { loadPolicy } from "../policy/index.js";
import type { Packet } from "../types/generated.js";
import { workNew } from "./operations.js";
import { selectedWork, updatePacket } from "./records.js";

export type ImportFormat = "folder" | "issues" | "pull-requests";

export type ImportSource = {
  kind: "folder" | "markdown" | "issue" | "pull-request";
  id: string;
  url?: string;
  path?: string;
  sha256: string;
};

export type ImportItem = {
  title: string;
  format: "folder" | "markdown" | "issue" | "pull-request";
  source: ImportSource;
  originalBytes: Uint8Array;
  originalPath?: string;
  originalFiles?: Array<{ path: string; sha256: string }>;
  index?: number;
};

export type ImportResult = {
  imported: Array<{ title: string; work: string; source: ImportSource }>;
  skipped: Array<{ title: string; source: ImportSource; reason: "unchanged" }>;
  dry_run: boolean;
};

const MB = 1024 * 1024;
const MAX_FILE_BYTES = 50 * MB;
const MAX_ITEMS = 20_000;
const MAX_DEPTH = 64;

function finding(code: string, message: string, fix: string): Finding {
  return fail(code, message, fix);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function within(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

async function assertSafePath(cwd: string, input: string): Promise<{ absolute: string; relative: string }> {
  const absolute = path.resolve(cwd, input);
  if (!within(path.resolve(cwd), absolute)) {
    throw finding("TN-PATH-ESCAPE", `Import path is outside the project: ${input}`, "Choose a folder or file inside the project.");
  }
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(absolute);
  } catch {
    throw finding("TN-USAGE-WORK", `Import source does not exist: ${input}`, "Choose an existing local folder or JSON file.");
  }
  if (info.isSymbolicLink()) {
    throw finding("TN-PATH-ESCAPE", `Import source is a symbolic link: ${input}`, "Copy the source into the project and import the copy.");
  }
  return { absolute, relative: path.relative(path.resolve(cwd), absolute).replaceAll("\\", "/") };
}

function firstHeading(bytes: Uint8Array, fallback: string): string {
  const text = Buffer.from(bytes).toString("utf8");
  const match = /^#\s+(.+)$/m.exec(text);
  const title = match?.[1]?.trim() || fallback;
  return title.slice(0, 120).trim() || fallback.slice(0, 120);
}

function folderTitle(folderName: string, files: Array<{ relative: string; bytes: Uint8Array }>): string {
  for (const file of files) {
    if (/^README\.md$/i.test(file.relative) || /\.md$/i.test(file.relative)) {
      const heading = /^#\s+(.+)$/m.exec(Buffer.from(file.bytes).toString("utf8"));
      if (heading?.[1]?.trim()) return heading[1].trim().slice(0, 120);
    }
  }
  return folderName.slice(0, 120);
}

async function readBoundedEntry(
  root: string,
  relative: string,
  name: string,
  entry: Dirent,
  depth: number,
): Promise<Array<{ relative: string; bytes: Uint8Array }>> {
  if (entry.name.startsWith(".")) return [];
  const childRelative = relative ? `${relative}/${name}` : name;
  const child = path.join(root, relative, name);
  if (entry.isSymbolicLink()) {
    throw finding("TN-PATH-ESCAPE", `Import folder contains a symbolic link: ${childRelative}`, "Copy the source without symbolic links.");
  }
  if (entry.isDirectory()) return readBoundedFolder(root, childRelative, depth + 1);
  if (!entry.isFile()) return [];
  if (/\.(zip|tar|tgz|gz|7z|rar)$/i.test(name)) {
    throw finding("TN-USAGE-WORK", `Import source is an archive: ${childRelative}`, "Provide an unpacked folder or JSON file.");
  }
  const info = await stat(child);
  if (info.size > MAX_FILE_BYTES) {
    throw finding("TN-USAGE-WORK", `Import file exceeds 50 MiB: ${childRelative}`, "Split or reduce the source file.");
  }
  return [{ relative: childRelative, bytes: await readFile(child) }];
}

async function readBoundedFolder(root: string, relative = "", depth = 0): Promise<Array<{ relative: string; bytes: Uint8Array }>> {
  if (depth > MAX_DEPTH) throw finding("TN-USAGE-WORK", "Import folder is deeper than 64 levels.", "Flatten or split the source folder.");
  const absolute = path.join(root, relative);
  const entries = await readdir(absolute, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const files: Array<{ relative: string; bytes: Uint8Array }> = [];
  for (const entry of entries) {
    files.push(...await readBoundedEntry(root, relative, entry.name, entry, depth));
  }
  if (files.length > MAX_ITEMS) {
    throw finding("TN-USAGE-WORK", "Import folder contains more than 20,000 files.", "Split the source folder.");
  }
  return files;
}

async function folderDigest(files: Array<{ relative: string; bytes: Uint8Array }>): Promise<string> {
  const manifest = files.map((file) => ({ path: file.relative, sha256: sha256(Buffer.from(file.bytes).toString("base64")) }));
  return `sha256:${sha256(JSON.stringify(manifest))}`;
}

async function jsonItems(
  bytes: Uint8Array,
  format: "issues" | "pull-requests",
  originalPath: string,
): Promise<ImportItem[]> {
  const value = parseJsonArray(bytes, originalPath);
  const items: ImportItem[] = [];
  for (let index = 0; index < value.length; index++) {
    items.push(normalizeJsonItem(value[index], index, format, bytes, originalPath));
  }
  return items;
}

function parseJsonArray(bytes: Uint8Array, originalPath: string): unknown[] {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    throw finding("TN-SCHEMA", `Import JSON is malformed: ${originalPath}`, "Export a valid JSON array from the local tool.");
  }
  if (!Array.isArray(value)) throw finding("TN-SCHEMA", `Import JSON must be an array: ${originalPath}`, "Use the JSON list export shape.");
  if (value.length > MAX_ITEMS) throw finding("TN-USAGE-WORK", "Import JSON contains more than 20,000 items.", "Split the export.");
  return value;
}

function normalizeJsonItem(
  item: unknown,
  index: number,
  format: "issues" | "pull-requests",
  bytes: Uint8Array,
  originalPath: string,
): ImportItem {
  if (!isObject(item)) throw finding("TN-SCHEMA", `Import item ${index + 1} is not an object`, "Use the local tool's JSON list export.");
  const number = typeof item.number === "number" ? item.number : undefined;
  const title = typeof item.title === "string" ? item.title.trim() : "";
  const url = typeof item.url === "string" ? item.url : "";
  const state = typeof item.state === "string" ? item.state : "";
  const required = format === "issues"
    ? number !== undefined && title && url && state && typeof item.body === "string"
    : number !== undefined && title && url && state && typeof item.body === "string" &&
      typeof item.headRefName === "string" && typeof item.baseRefName === "string";
  if (!required) {
    throw finding(
      "TN-SCHEMA",
      `Import item ${index + 1} is not in the supported ${format === "issues" ? "gh issue list" : "gh pr list"} JSON shape`,
      "Use gh issue list --json or gh pr list --json with number,title,body,url,state and pull-request branch fields.",
    );
  }
  const itemBytes = Buffer.from(`${JSON.stringify(item, null, 2)}\n`, "utf8");
  const kind = format === "issues" ? "issue" : "pull-request";
  return {
    title,
    format: kind,
    source: { kind, id: url, url, path: originalPath, sha256: `sha256:${sha256(itemBytes)}` },
    originalBytes: Buffer.from(bytes),
    originalPath,
    index,
  };
}

async function existingSource(
  cwd: string,
  source: ImportSource,
): Promise<"unchanged" | "changed" | undefined> {
  const policy = await loadPolicy({ cwd });
  const records = policy.paths.records.replaceAll("\\", "/").replace(/\/+$/, "");
  const packets = path.join(cwd, ...records.split("/"), "packets");
  let entries: Dirent[] = [];
  try {
    entries = await readdir(packets, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const packetPath = path.join(packets, entry.name, "packet.yaml");
    try {
      const packet = parse(await readFile(packetPath, "utf8")) as Packet & { "x-source"?: ImportSource };
      const stored = packet["x-source"];
      if (stored && stored.kind === source.kind && stored.id === source.id) {
        if (stored.sha256 === source.sha256) return "unchanged";
        return "changed";
      }
    } catch {}
  }
  return undefined;
}

async function storeJsonSource(directory: string, item: ImportItem): Promise<void> {
  await writeAtomic(path.join(directory, "import-source.json"), item.originalBytes);
  if (item.index !== undefined) {
    await writeAtomic(path.join(directory, "import-index.json"), `${JSON.stringify({ index: item.index }, null, 2)}\n`);
  }
}

async function storeMarkdownSource(directory: string, item: ImportItem): Promise<void> {
  await writeAtomic(path.join(directory, "import-source.md"), item.originalBytes);
}

async function storeFolderSource(directory: string, item: ImportItem): Promise<void> {
  if (!item.originalPath) return;
  const target = path.join(directory, "import-source");
  await mkdir(target, { recursive: true });
  await cp(item.originalPath, target, { recursive: true, dereference: false, verbatimSymlinks: false });
  if (item.originalFiles) {
    await writeAtomic(
        path.join(directory, "import-source-manifest.json"),
        `${JSON.stringify(item.originalFiles, null, 2)}\n`,
    );
  }
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: format dispatch and source validation are kept together so one import result cannot diverge.
export async function importSource(
  cwd: string,
  input: string,
  options: {
    format?: ImportFormat | undefined;
    dryRun?: boolean | undefined;
    now?: () => Date;
  } = {},
): Promise<ImportResult> {
  const root = path.resolve(cwd);
  const safe = await assertSafePath(root, input);
  const info = await lstat(safe.absolute);
  if (info.size > MAX_FILE_BYTES && info.isFile()) {
    throw finding("TN-USAGE-WORK", `Import file exceeds 50 MiB: ${input}`, "Split or reduce the source file.");
  }
  let items: ImportItem[] = [];
  let format = options.format;
  if (info.isDirectory()) {
    if (format && format !== "folder") {
      throw finding("TN-SCHEMA", "A folder source cannot use issue or pull-request JSON format.", "Use --format folder.");
    }
    format = "folder";
    const files = await readBoundedFolder(safe.absolute);
    if (files.length === 0) throw finding("TN-USAGE-WORK", "Import folder contains no source files.", "Choose a folder with Markdown or other local source files.");
    const bytes = Buffer.from(`${JSON.stringify(files.map((file) => ({
      path: file.relative,
      bytes: Buffer.from(file.bytes).toString("base64"),
    })), null, 2)}\n`, "utf8");
    const digest = await folderDigest(files);
    const title = folderTitle(path.basename(safe.absolute), files);
    items.push({
      title,
      format: "folder",
      source: { kind: "folder", id: safe.relative, path: safe.relative, sha256: digest },
      originalBytes: bytes,
      originalPath: safe.absolute,
      originalFiles: files.map((file) => ({
        path: file.relative,
        sha256: `sha256:${sha256(Buffer.from(file.bytes).toString("base64"))}`,
      })),
    });
  } else if (info.isFile()) {
    if (!options.format || options.format === "folder") {
      if (!/\.md$/i.test(safe.absolute) && format !== "folder") {
        throw finding("TN-SCHEMA", "A JSON import needs --format issues or --format pull-requests.", "Pass the JSON export format.");
      }
      if (/\.md$/i.test(safe.absolute)) {
        const bytes = await readFile(safe.absolute);
        const name = path.basename(safe.absolute);
        items.push({
          title: firstHeading(bytes, name.replace(/\.md$/i, "")),
          format: "markdown",
          source: { kind: "markdown", id: safe.relative, path: safe.relative, sha256: `sha256:${sha256(bytes)}` },
          originalBytes: bytes,
          originalPath: safe.absolute,
        });
        format = "folder";
      } else {
        throw finding("TN-SCHEMA", "Only Markdown or issue/PR JSON files are supported.", "Use --format folder, issues or pull-requests.");
      }
    } else {
      const bytes = await readFile(safe.absolute);
      items = await jsonItems(bytes, options.format, safe.relative);
      format = options.format;
    }
  } else {
    throw finding("TN-USAGE-WORK", `Import source is not a regular file or folder: ${input}`, "Choose a Markdown file or folder.");
  }
  if (items.length > MAX_ITEMS) throw finding("TN-USAGE-WORK", "Import source contains more than 20,000 items.", "Split the source.");

  const result: ImportResult = { imported: [], skipped: [], dry_run: options.dryRun === true };
  for (const item of items) {
    const duplicate = await existingSource(root, item.source);
    if (duplicate === "unchanged") {
      result.skipped.push({ title: item.title, source: item.source, reason: "unchanged" });
      continue;
    }
    if (duplicate === "changed") {
      throw finding(
        "TN-WORK-STALE",
        `Imported source changed: ${item.source.id}`,
        `Existing digest ${item.source.sha256} is not the new source. Refuse overwrite; inspect both digests.`,
      );
    }
    if (options.dryRun) {
      result.imported.push({ title: item.title, work: "(dry-run)", source: item.source });
      continue;
    }
    const fallback = /^[\p{ASCII}]+$/u.test(item.title)
      ? item.title
      : `Imported ${item.format} ${item.source.sha256.slice(-8)}`;
    const title = fallback.trim().slice(0, 120) || `Imported ${item.format}`;
    const created = await workNew({
      title,
      type: "feature",
      workType: "import",
      lane: "careful",
      base: "main",
      allowedDirty: item.source.path ? [item.source.path] : undefined,
    }, {
      cwd: root,
      ...(options.now ? { now: options.now } : {}),
    });
    const alias = created.result.work?.alias;
    if (!alias) throw finding("TN-WORK-EXISTS", `Could not identify imported work for ${item.title}.`, "Inspect the work board.");
    const identity = await selectedWork(root, alias);
    await updatePacket(identity, (document) => {
      const sourceRef = item.source.url ?? item.source.path ?? item.source.id;
      document.setIn(["title"], item.title.slice(0, 120));
      document.setIn(["source"], sourceRef);
      document.setIn(["x-source"], item.source);
    });
    if (item.format === "markdown") await storeMarkdownSource(identity.directory, item);
    if (item.format === "issue" || item.format === "pull-request") await storeJsonSource(identity.directory, item);
    if (item.format === "folder") await storeFolderSource(identity.directory, item);
    result.imported.push({ title: item.title, work: alias, source: item.source });
  }
  return result;
}
