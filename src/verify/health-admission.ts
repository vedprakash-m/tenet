import { parseDocument } from "yaml";
import { git } from "../core/git.js";
import { match } from "../policy/index.js";
import type { Lane } from "./health-readiness.js";

function laneFrom(lanes: Set<Lane>): Lane | undefined {
  if (lanes.has("careful") || lanes.has("deep")) {
    return lanes.has("careful") && lanes.has("deep") ? undefined : lanes.has("careful") ? "careful" : "deep";
  }
  return lanes.has("express") && lanes.has("quick") ? undefined : lanes.values().next().value;
}

/** PR-native work is quick; changed packets can explicitly name another lane (R-186). */
export async function readHealthAdmissionScope(cwd: string, base: string, head: string, records: string,
  areas: ReadonlyMap<string, { paths: string[] }>): Promise<{ lane: Lane | undefined; areas: string[] }> {
  const paths = (await git(["--literal-pathspecs", "diff", "--name-only", "--no-renames", "-z", base, head, "--"], { cwd }))
    .split("\0").filter(Boolean);
  const affected = [...areas].filter(([, area]) => paths.some((path) => match(area.paths, path))).map(([name]) => name).sort();
  const root = records.replaceAll("\\", "/").replace(/\/+$/, "");
  const prefix = root === "." ? "packets/" : `${root}/packets/`;
  const packets = paths.filter((path) => path.startsWith(prefix) && path.endsWith("/packet.yaml") &&
    path.slice(prefix.length).split("/").length === 2);
  if (!packets.length) return { lane: "quick", areas: affected };
  const lanes = new Set<Lane>();
  for (const filename of packets) {
    const parsed = parseDocument(await git(["show", `${head}:${filename}`], { cwd }), { uniqueKeys: true });
    const lane = parsed.errors.length ? undefined : (parsed.toJS() as { lane?: unknown } | null)?.lane;
    if (lane !== "express" && lane !== "quick" && lane !== "careful" && lane !== "deep") return { lane: undefined, areas: affected };
    lanes.add(lane);
  }
  return { lane: laneFrom(lanes), areas: affected };
}
