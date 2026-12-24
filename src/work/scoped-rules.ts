import path from "node:path";
import { git, readBlobsById, readRawTree } from "../core/git.js";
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

function applies(rule: string, selectors: string[]): boolean {
  if (!rule) return true;
  for (const input of selectors) {
    const selector = input.replaceAll("\\", "/").replace(/^\.\//, "");
    if (!selector || selector.startsWith("/") || selector.startsWith("!") || selector.split("/").includes("..")) continue;
    const glob = /[*?[\]{}()]/.test(selector);
    if (!glob) {
      if (ancestor(rule, selector)) return true;
      continue;
    }
    const parts = selector.split("/");
    const first = parts.findIndex((part) => /[*?[\]{}()]/.test(part));
    const prefix = parts.slice(0, first).join("/");
    if (ancestor(rule, prefix) || match(selector, rule) || match(selector, `${rule}/__tenet_scope__`)) return true;
  }
  return false;
}

export async function scopedRuleInputs(cwd: string, base: string, selectors: string[]): Promise<{
  inputs: Rule[]; omitted: Array<{ path: string; reason: string }>;
}> {
  const candidates = (await readRawTree(base, { cwd })).filter((entry) => {
    const filename = entry.path.toString("utf8");
    return path.posix.basename(filename) === "AGENTS.md" && applies(directory(filename), selectors);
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
