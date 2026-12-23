import { git, readBlobsById, readRawTree } from "../core/git.js";
import { advanceDurability, emptyDurabilityState, type DurabilityHistory, type DurabilityState } from "./durability.js";

export type DurabilityHistoryOptions = { cwd?: string; head?: string; state?: DurabilityState | null; pageSize?: number };

function logical(text: Buffer): number {
  if (!text.length) return 0;
  let lines = 1;
  for (let index = 0; index < text.length; index++) if (text[index] === 10 || text[index] === 13 && text[index + 1] !== 10) lines++;
  return text.at(-1) === 10 || text.at(-1) === 13 ? lines - 1 : lines;
}

async function pathChanges(cwd: string, parent: string | null, commit: string): Promise<NonNullable<DurabilityHistory["paths"]>> {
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
    "--no-renames", parent, commit, "--"], { cwd })) : "";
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
    if (!name.startsWith("src/") && !name.startsWith("test/")) continue;
    if ([...renames.values()].includes(name) && !currentBy.has(name)) continue;
    const before = oldBy.get(name), after = currentBy.get(name);
    if (before?.oid === after?.oid) continue;
    const oldText = before?.type === "blob" ? blobs.get(before.oid) : undefined;
    const newText = after?.type === "blob" ? blobs.get(after.oid) : undefined;
    if (after && after.type !== "blob" || before && before.type !== "blob") continue;
    const oversized = (oldText && logical(oldText) > 20_000) || (newText && logical(newText) > 20_000);
    if (oversized) { paths[name] = { oversized: true }; continue; }
    const binary = oldText?.includes(0) || newText?.includes(0);
    if (binary) { paths[name] = { binary: true }; continue; }
    const found = hunks.get(name);
    const rename = renames.get(name);
    if (rename && !before) {
      const original = oldBy.get(rename);
      const originalText = original ? blobs.get(original.oid) : undefined;
      paths[name] = { old: originalText?.toString("utf8") ?? null, current: newText?.toString("utf8") ?? null,
        renamed_from: rename, ...(found ? { hunks: found } : {}) };
      continue;
    }
    paths[name] = { old: oldText?.toString("utf8") ?? null, current: newText?.toString("utf8") ?? null,
      ...(found ? { hunks: found } : {}) };
  }
  return paths;
}

export async function readDurabilityHistory(options: DurabilityHistoryOptions = {}): Promise<DurabilityState> {
  const cwd = options.cwd ?? process.cwd();
  const head = options.head ?? (await git(["rev-parse", "HEAD"], { cwd })).trim();
  const state = options.state ?? emptyDurabilityState();
  if (state.processed_head === head) return state;
  const current = state.processed_head;
  let ancestor = false;
  if (current) {
    ancestor = await git(["merge-base", "--is-ancestor", current, head], { cwd }).then(() => true, () => false);
  }
  let next = ancestor ? structuredClone(state) : emptyDurabilityState();
  const revisions = (await git(["rev-list", "--first-parent", "--reverse", ...(ancestor && current ? [`${current}..${head}`] : [head])], { cwd }))
    .trim().split(/\r?\n/).filter(Boolean);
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
      const paths = await pathChanges(cwd, parent, commit);
      next = advanceDurability(next, [{ commit, parent, integrated_at, message: info.slice(2).join("\n"), paths }]);
    }
  }
  next.processed_head = head;
  return next;
}

export async function durabilityInputs(cwd: string): Promise<{
  integrations: Array<{ commit: string; work_id?: string | null; integrated_at: string; accepted?: boolean; supersedes?: string | null }>;
  attribution: Array<{ commit: string; work_id?: string | null; agent_definition: string | null; work_type?: string | null; revision: string; supersedes?: string | null; accepted?: boolean }>;
}> {
  const tip = await git(["rev-parse", "--verify", "--quiet", "refs/tenet/records"], { cwd }).then((value) => value.trim(), () => "");
  if (!tip) return { integrations: [], attribution: [] };
  const names = (await git(["ls-tree", "-r", "--name-only", tip, "--", "works/"], { cwd })).split("\n").filter((name) =>
    /^works\/[^/]+\/events\/[^/]+\.json$/.test(name));
  const integrations: Awaited<ReturnType<typeof durabilityInputs>>["integrations"] = [];
  const attribution: Awaited<ReturnType<typeof durabilityInputs>>["attribution"] = [];
  for (const name of names) {
    const raw = await git(["show", `${tip}:${name}`], { cwd });
    let event: { type?: string; data?: Record<string, unknown>; work?: string; id?: string; time?: string };
    try { event = JSON.parse(raw); } catch { continue; }
    const data = event.data ?? {};
    const commit = typeof data.commit === "string" ? data.commit : typeof data.integration_commit === "string" ? data.integration_commit : null;
    if (!commit) continue;
    if (event.type === "work.integrated" && typeof data.integrated_at === "string") {
      integrations.push({ commit, ...(event.work ? { work_id: event.work } : {}), integrated_at: data.integrated_at, accepted: true });
    } else if (event.type === "attribution" && typeof data.agent_definition === "string" && typeof data.revision === "string") {
      attribution.push({ commit, ...(event.work ? { work_id: event.work } : {}), agent_definition: data.agent_definition,
        ...(typeof data.work_type === "string" ? { work_type: data.work_type } : {}), revision: data.revision,
        ...(typeof data.supersedes === "string" ? { supersedes: data.supersedes } : {}), accepted: true });
    }
  }
  return { integrations, attribution };
}
