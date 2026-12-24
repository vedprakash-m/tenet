import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { sha256 } from "../core/hash.js";
import { fail, type Finding } from "../core/output.js";

export type ImportFormat = "folder" | "issues" | "pull-requests";
export type ImportKind = "folder" | "markdown" | "issue" | "pull-request";

export type ImportSource = { kind: ImportKind; id: string; url?: string; path?: string; sha256: string };
export type ImportSkip = {
  reason: "unchanged" | "duplicate" | "not-markdown" | "hidden" | "no-markdown";
  path?: string;
  title?: string;
  source?: ImportSource;
};
/** One work item to be; `files` are the exact bytes kept beside its packet. */
export type ImportItem = { title: string; source: ImportSource; files: Array<{ name: string; bytes: Buffer }> };
export type ImportPlan = { path: string; items: ImportItem[]; skipped: ImportSkip[] };

const MAX_BYTES = 50 * 1024 * 1024;
const MAX_ENTRIES = 20_000;
const MAX_DEPTH = 64;

export function importFinding(code: string, message: string, fix: string): Finding {
  return fail(code, message, fix);
}

const schema = (message: string) => importFinding("TN-SCHEMA", message, "Use a Markdown file or folder, or the JSON from gh issue list --json or gh pr list --json.");
const tooBig = (message: string) => importFinding("TN-USAGE-WORK", message, "Split or reduce the source.");
const linked = (name: string) => importFinding("TN-PATH-ESCAPE", `Import refuses a link or junction: ${display(name)}`, "Copy the files into the project without links and import the copy.");

/** Text from a file name or an export, safe to print on one line. */
export function display(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, "?");
}

/** One line of plain text: no control characters, Markdown or HTML structure. */
function plainTitle(text: string, fallback: string): string {
  const clean = (value: string) => [...value
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^<>]*>/g, " ")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/[<>[\]`#*|\\]+/g, "")
    .replace(/\s+/g, " ")
    .trim()].slice(0, 120).join("").trim();
  return clean(text) || clean(fallback) || "Imported item";
}

function within(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Resolves the chosen path, refusing a link at any step below the project. */
async function chosenPath(cwd: string, input: string, records: string): Promise<{ absolute: string; relative: string }> {
  const root = path.resolve(cwd);
  const absolute = path.resolve(root, input);
  const outside = () => importFinding("TN-PATH-ESCAPE", `Import path is outside the project: ${display(input)}`, "Choose a folder or file inside the project.");
  if (!within(root, absolute)) throw outside();
  let step = root;
  for (const part of path.relative(root, absolute).split(path.sep).filter(Boolean)) {
    step = path.join(step, part);
    const info = await lstat(step).catch(() => {
      throw importFinding("TN-USAGE-WORK", `Import source does not exist: ${display(input)}`, "Choose an existing local folder or file.");
    });
    if (info.isSymbolicLink()) throw linked(path.relative(root, step));
  }
  const realRoot = await realpath(root);
  const real = await realpath(absolute);
  if (!within(realRoot, real)) throw outside();
  const relative = path.relative(realRoot, real).replaceAll("\\", "/");
  const lower = `${relative.toLowerCase()}/`;
  const own = `${records.toLowerCase()}/`;
  if (!relative || lower.startsWith(own) || own.startsWith(lower) || lower.startsWith(".git/") || lower.startsWith(".tenet/")) {
    throw importFinding("TN-USAGE-WORK", "Import cannot take the project itself or Tenet's or Git's own folders.", "Choose a folder that holds only the source to import.");
  }
  return { absolute: real, relative };
}

type Budget = { entries: number; bytes: number };
type Markdown = { name: string; bytes: Buffer };

async function readBounded(filename: string, budget: Budget): Promise<Buffer> {
  budget.bytes += (await lstat(filename)).size;
  if (budget.bytes > MAX_BYTES) throw tooBig("Import source exceeds 50 MiB.");
  return readFile(filename);
}

/** Markdown files below one directory entry; everything else is only listed. */
async function walk(absolute: string, shown: string, name: string, depth: number, budget: Budget, skipped: ImportSkip[]): Promise<Markdown[]> {
  if (depth > MAX_DEPTH) throw tooBig("Import folder is deeper than 64 levels.");
  budget.entries += 1;
  if (budget.entries > MAX_ENTRIES) throw tooBig("Import folder contains more than 20,000 entries.");
  const info = await lstat(absolute);
  if (info.isSymbolicLink()) throw linked(shown);
  if (path.basename(absolute).startsWith(".")) {
    skipped.push({ reason: "hidden", path: shown });
    return [];
  }
  if (info.isDirectory()) {
    const found: Markdown[] = [];
    for (const child of (await readdir(absolute)).sort()) {
      found.push(...await walk(path.join(absolute, child), `${shown}/${child}`, name ? `${name}/${child}` : child, depth + 1, budget, skipped));
    }
    return found;
  }
  if (!info.isFile() || !/\.md$/i.test(absolute)) {
    skipped.push({ reason: "not-markdown", path: shown });
    return [];
  }
  return [{ name, bytes: await readBounded(absolute, budget) }];
}

function heading(files: Markdown[]): string {
  const readme = files.filter((file) => /^readme\.md$/i.test(file.name));
  for (const file of [...readme, ...files]) {
    const match = /^#[ \t]+(.+)$/m.exec(file.bytes.toString("utf8"));
    if (match?.[1]?.trim()) return match[1];
  }
  return "";
}

function markdownItem(id: string, bytes: Buffer): ImportItem {
  const file = { name: "import-source.md", bytes };
  return {
    title: plainTitle(heading([file]), path.posix.basename(id).replace(/\.md$/i, "")),
    source: { kind: "markdown", id, path: id, sha256: `sha256:${sha256(bytes)}` },
    files: [file],
  };
}

function folderItem(id: string, files: Markdown[]): ImportItem {
  const manifest = files.map((file) => ({ path: file.name, sha256: `sha256:${sha256(file.bytes)}` }));
  // Stored with a suffix so no kept file is picked up by name as instructions.
  const kept = files.map((file) => ({ name: `import-source/${file.name}.source`, bytes: file.bytes }));
  return {
    title: plainTitle(heading(files), path.posix.basename(id)),
    source: { kind: "folder", id, path: id, sha256: `sha256:${sha256(JSON.stringify(manifest))}` },
    files: [...kept, { name: "import-source-manifest.json", bytes: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) }],
  };
}

async function folderPlan(absolute: string, relative: string): Promise<ImportPlan> {
  const budget: Budget = { entries: 0, bytes: 0 };
  const plan: ImportPlan = { path: relative, items: [], skipped: [] };
  for (const child of (await readdir(absolute)).sort()) {
    const full = path.join(absolute, child);
    const id = `${relative}/${child}`;
    const directory = (await lstat(full)).isDirectory();
    const before = plan.skipped.length;
    const found = await walk(full, id, directory ? "" : child, 1, budget, plan.skipped);
    if (directory && found.length) plan.items.push(folderItem(id, found));
    else if (directory && plan.skipped.length === before) plan.skipped.push({ reason: "no-markdown", path: id });
    else if (found[0] && !directory) plan.items.push(markdownItem(id, found[0].bytes));
  }
  if (!plan.items.length) throw importFinding("TN-USAGE-WORK", "Import folder contains no Markdown files.", "Choose a folder with Markdown files.");
  return plan;
}

type Frame = { object: boolean; keys: Set<string>; wantKey: boolean };

function stringEnd(text: string, start: number): number {
  for (let index = start + 1; index < text.length; index += 1) {
    if (text[index] === "\\") index += 1;
    else if (text[index] === '"') return index;
  }
  return text.length;
}

function noteKey(frame: Frame | undefined, literal: string): void {
  if (!frame?.object || !frame.wantKey) return;
  frame.wantKey = false;
  let key: string;
  try {
    key = JSON.parse(literal) as string;
  } catch {
    throw schema("Import JSON is malformed.");
  }
  if (frame.keys.has(key)) throw schema(`Import JSON repeats a key: ${display(key).slice(0, 40)}`);
  frame.keys.add(key);
}

/** Bounds depth and repeated keys before parsing, and finds each item's own bytes. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one pass over the text; splitting it would split its state.
function scanJson(text: string): string[] {
  const stack: Frame[] = [];
  const items: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') {
      const end = stringEnd(text, index);
      noteKey(stack.at(-1), text.slice(index, end + 1));
      index = end;
    } else if (char === "{" || char === "[") {
      if (stack.length === 1) start = index;
      stack.push({ object: char === "{", keys: new Set(), wantKey: true });
      if (stack.length > MAX_DEPTH) throw schema("Import JSON is deeper than 64 levels.");
    } else if (char === "}" || char === "]") {
      stack.pop();
      if (stack.length === 1) items.push(text.slice(start, index + 1));
    } else if (char === ",") {
      const frame = stack.at(-1);
      if (frame) frame.wantKey = true;
    }
  }
  return items;
}

function webUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 500 || !/^https?:\/\/[^\s\p{Cc}\p{Cf}<>"'`\\]+$/u.test(value)) return undefined;
  return value;
}

function jsonItem(raw: string, value: unknown, index: number, format: "issues" | "pull-requests", file: string): ImportItem {
  const command = format === "issues" ? "gh issue list" : "gh pr list";
  const refuse = () => schema(`Import item ${index + 1} is not the ${command} JSON shape (number, title, body, url, state${format === "issues" ? "" : ", headRefName, baseRefName"}).`);
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw refuse();
  const item = value as Record<string, unknown>;
  const url = webUrl(item.url);
  const strings = [item.title, item.body, item.state, ...(format === "issues" ? [] : [item.headRefName, item.baseRefName])];
  if (!Number.isInteger(item.number) || !url || strings.some((field) => typeof field !== "string")) throw refuse();
  if (format === "issues" && "headRefName" in item) throw schema(`Import item ${index + 1} is a gh pr list export; use --format pull-requests.`);
  const bytes = Buffer.from(raw, "utf8");
  return {
    title: plainTitle(item.title as string, `Imported item ${String(item.number)}`),
    source: { kind: format === "issues" ? "issue" : "pull-request", id: url, url, path: file, sha256: `sha256:${sha256(bytes)}` },
    files: [{ name: "import-source.json", bytes }],
  };
}

function jsonPlan(bytes: Buffer, format: "issues" | "pull-requests", file: string): ImportPlan {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw schema("Import JSON is not UTF-8.");
  }
  const raw = scanJson(text);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw schema("Import JSON is malformed.");
  }
  if (!Array.isArray(value)) throw schema("Import JSON must be an array.");
  if (value.length > MAX_ENTRIES) throw tooBig("Import JSON contains more than 20,000 items.");
  return { path: file, items: value.map((item, index) => jsonItem(raw[index] ?? "", item, index, format, file)), skipped: [] };
}

/** Reads and checks the whole source; nothing is written here. */
export async function readImport(cwd: string, input: string, records: string, format?: ImportFormat): Promise<ImportPlan> {
  const chosen = await chosenPath(cwd, input, records);
  const info = await lstat(chosen.absolute);
  const json = format === "issues" || format === "pull-requests";
  if (info.isDirectory()) {
    if (json) throw schema("A folder cannot be read as an issue or pull-request export.");
    return folderPlan(chosen.absolute, chosen.relative);
  }
  if (!info.isFile()) throw schema("Import source is not a regular file or folder.");
  if (!json && !/\.md$/i.test(chosen.absolute)) throw schema("A JSON import needs --format issues or --format pull-requests; other files are not read.");
  const bytes = await readBounded(chosen.absolute, { entries: 0, bytes: 0 });
  if (json) return jsonPlan(bytes, format, chosen.relative);
  return { path: chosen.relative, items: [markdownItem(chosen.relative, bytes)], skipped: [] };
}
