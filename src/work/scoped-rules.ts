import path from "node:path";
import { parse } from "yaml";
import { git, pinCommit, readBlobsById, readRawTree } from "../core/git.js";
import { sha256 } from "../core/hash.js";
import { match } from "../policy/index.js";

const maxFile = 16 * 1024;
const maxTotal = 64 * 1024;
const maxFiles = 32;

type Rule = { name: string; source: string; trust: string; hash: string };

function directory(filename: string): string {
  const parent = path.posix.dirname(filename);
  return parent === "." ? "" : parent;
}

function ancestor(directory: string, target: string): boolean {
  return directory === "" || target === directory || target.startsWith(directory + "/");
}

function glob(pattern: string): boolean {
  return /[*?]/.test(pattern);
}

function literal(pattern: string): string {
  return pattern.replace(/[()[\]]/g, "\\$&");
}

function sample(pattern: string): string {
  return pattern.replace(/\*\*/g, "__tenet_scope__").replace(/\*/g, "__tenet_scope__").replace(/\?/g, "x");
}

function applies(rule: string, selectors: string[], tracked: string[]): boolean {
  if (!rule) return true;
  for (const input of selectors) {
    const selector = input.replaceAll("\\", "/").replace(/^\.\//, "");
    if (!selector || selector.startsWith("/") || selector.startsWith("!") || selector.split("/").includes("..")) continue;
    if (ancestor(rule, selector.replace(/\/$/, ""))) return true;
    if (!glob(selector)) {
      continue;
    }
    const parts = selector.split("/");
    const first = parts.findIndex(glob);
    const prefix = parts.slice(0, first).join("/");
    const pattern = literal(selector);
    if (ancestor(rule, prefix) || match(pattern, `${rule}/${sample(parts.at(-1) ?? "") || "__tenet_scope__"}`) ||
        tracked.some((filename) => ancestor(rule, filename) && match(pattern, filename))) return true;
  }
  return false;
}

function recorded(value: unknown): string | undefined {
  return typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value) ? value : undefined;
}

function packetBase(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const packet = value as Record<string, unknown>;
  const candidate = packet.candidate;
  return recorded(packet["x-base-commit"]) ?? recorded(packet["x-base"]) ??
    (candidate && typeof candidate === "object" && !Array.isArray(candidate) ? recorded((candidate as Record<string, unknown>).base) : undefined);
}

export async function scopedRuleBase(cwd: string, filename: string, packet: unknown): Promise<{
  base?: string; warning?: string;
}> {
  const history = (await git(["log", "--follow", "--diff-filter=A", "--format=%H", "--", filename], { cwd })).trim();
  const first = history.split("\n").filter(Boolean).at(-1);
  let base = packetBase(packet);
  if (first) {
    const bytes = await git(["show", `${first}:${filename}`], { cwd });
    const original = packetBase(parse(bytes));
    if (original !== base) {
      if (!original) return { warning: "Scoped rules omitted: the packet has no recorded base commit; a later change cannot supply one." };
      base = original;
      return { base: await pinCommit(base, { cwd }), warning: "The packet base commit changed; scoped rules use the original recorded base commit." };
    }
    base = original;
  }
  if (!base) return { warning: "Scoped rules omitted: no base commit was recorded for this assignment." };
  return { base: await pinCommit(base, { cwd }) };
}

export async function scopedRuleInputs(cwd: string, base: string, selectors: string[]): Promise<{
  inputs: Rule[]; omitted: Array<{ path: string; reason: string }>;
}> {
  const tree = await readRawTree(base, { cwd });
  const tracked = tree.filter((entry) => entry.type === "blob").map((entry) => entry.path.toString("utf8"));
  const candidates = tree.filter((entry) => {
    const filename = entry.path.toString("utf8");
    return path.posix.basename(filename) === "AGENTS.md" && applies(directory(filename), selectors, tracked);
  }).sort((left, right) => {
    const a = left.path.toString("utf8"), b = right.path.toString("utf8");
    return directory(a).split("/").filter(Boolean).length - directory(b).split("/").filter(Boolean).length ||
      (a < b ? -1 : a > b ? 1 : 0);
  });
  const inputs: Rule[] = [];
  const omitted: Array<{ path: string; reason: string }> = [];
  const selected: typeof candidates = [];
  let total = 0;
  for (const entry of candidates) {
    const filename = entry.path.toString("utf8");
    if (entry.type !== "blob" || !["100644", "100755"].includes(entry.mode)) {
      omitted.push({ path: filename, reason: "not a tracked regular file" });
      continue;
    }
    if (selected.length >= maxFiles) {
      omitted.push({ path: filename, reason: `exceeds the ${maxFiles}-file limit` });
      continue;
    }
    const size = Number((await git(["cat-file", "-s", entry.oid], { cwd })).trim());
    if (!Number.isSafeInteger(size)) throw new Error(`invalid Git blob size for ${filename}`);
    if (size > maxFile || total + size > maxTotal) {
      omitted.push({ path: filename, reason: `exceeds the ${maxFile}-byte file or ${maxTotal}-byte total limit` });
      continue;
    }
    total += size;
    selected.push(entry);
  }
  const blobs = await readBlobsById(selected.map((entry) => entry.oid), { cwd });
  for (const entry of selected) {
    const filename = entry.path.toString("utf8");
    const blob = blobs.get(entry.oid);
    if (!blob) throw new Error(`Git did not return scoped rule ${filename}`);
    inputs.push({ name: `scoped-rule:${filename}`, source: filename, trust: "repository", hash: `sha256:${sha256(blob)}` });
  }
  return { inputs, omitted };
}
