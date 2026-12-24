import { parseDocument } from "yaml";
import { git } from "../core/git.js";
import { sha256 } from "../core/hash.js";
import { validate } from "../core/schema.js";
import { match } from "../policy/index.js";
import type { Lane } from "./health-readiness.js";

function laneFrom(lanes: Set<Lane>): Lane | undefined {
  if (lanes.size !== 1) return "quick";
  return lanes.values().next().value;
}

function packetData(contents: string): { id?: unknown; lane?: unknown; title?: unknown } | undefined {
  try {
    const parsed = parseDocument(contents, { uniqueKeys: true });
    return parsed.errors.length ? undefined : parsed.toJS({ maxAliasCount: 100 });
  } catch { return undefined; }
}

async function packetLane(cwd: string, base: string, head: string, filename: string,
  approved?: (work: string, definition: string, criteria: string) => boolean): Promise<Lane | undefined> {
  const contents = await git(["show", `${head}:${filename}`], { cwd }).catch(() => undefined);
  if (contents === undefined) return undefined;
  const packet = packetData(contents);
  const lane = packet?.lane;
  if (lane !== "express" && lane !== "quick" && lane !== "careful" && lane !== "deep") return undefined;
  if (lane === "express" || lane === "quick") return lane;
  if (typeof packet?.id !== "string" || !/^CP-(?:\d{4}|[0-9A-HJKMNP-TV-Z]{6,52})$/.test(packet.id) ||
      typeof packet.title !== "string" || !packet.title.trim()) return undefined;
  const prior = await git(["show", `${base}:${filename}`], { cwd }).catch(() => undefined);
  const priorLane = prior === undefined ? undefined : packetData(prior)?.lane;
  if (priorLane === "careful" || priorLane === "deep") return lane;
  const folder = filename.slice(0, -"/packet.yaml".length);
  const [definition, criteria] = await Promise.all([
    git(["show", `${head}:${folder}/definition.md`], { cwd }).catch(() => ""),
    git(["show", `${head}:${folder}/criteria.json`], { cwd }).catch(() => ""),
  ]);
  if (!definition.trim()) return undefined;
  try {
    const data: unknown = JSON.parse(criteria);
    return validate("criteria", data).ok && (data as { work: string }).work === packet.id &&
      approved?.(packet.id, `sha256:${sha256(Buffer.from(definition))}`, `sha256:${sha256(Buffer.from(criteria))}`) ? lane : undefined;
  } catch { return undefined; }
}

/** PR-native work is quick; changed packets can explicitly name another lane (R-186). */
export async function readHealthAdmissionScope(cwd: string, base: string, head: string, records: string,
  areas: ReadonlyMap<string, { paths: string[] }>, approved?: (work: string, definition: string, criteria: string) => boolean):
  Promise<{ lane: Lane | undefined; areas: string[] }> {
  const mergeBase = (await git(["merge-base", base, head], { cwd })).trim();
  const paths = (await git(["--literal-pathspecs", "diff", "--name-only", "--no-renames", "-z", mergeBase, head, "--"], { cwd }))
    .split("\0").filter(Boolean);
  const affected = [...areas].filter(([, area]) => paths.some((path) => match(area.paths, path))).map(([name]) => name).sort();
  const root = records.replaceAll("\\", "/").replace(/\/+$/, "");
  const prefix = root === "." ? "packets/" : `${root}/packets/`;
  const packets = paths.filter((path) => path.startsWith(prefix) && path.endsWith("/packet.yaml") &&
    path.slice(prefix.length).split("/").length === 2);
  if (!packets.length) return { lane: "quick", areas: affected };
  const lanes = new Set<Lane>();
  for (const filename of packets) {
    const present = await git(["cat-file", "-e", `${head}:${filename}`], { cwd }).then(() => true, () => false);
    if (!present) continue;
    const lane = await packetLane(cwd, mergeBase, head, filename, approved);
    if (lane === undefined) { lanes.add("quick"); continue; }
    lanes.add(lane);
  }
  return { lane: laneFrom(lanes) ?? "quick", areas: affected };
}
