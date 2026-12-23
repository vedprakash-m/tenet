import { git } from "../core/git.js";
import { jcs, sha256 } from "../core/hash.js";
import { validate } from "../core/schema.js";
import { parseDocument } from "yaml";

export const APPROVE_DEFINITION = "approve-definition";

/** The define loop's gate options in order, stop first; `/tenet pick <n>` answers by position. */
export const definitionChoices = [
  { id: "1", label: "stop" }, { id: "2", label: "revise" }, { id: "3", label: "approve" },
] as const;

/** `limits.rounds` of the define loop (kit/loops/define.yaml). */
const reviewRounds = 5;

export type DefinitionAwaitingApproval = {
  work: string;
  title: string;
  definition_digest: string;
  criteria_digest: string;
};

type GateData = { station?: unknown; verdict?: unknown; disposition?: unknown; subject?: unknown; stop?: unknown };

/** What one review of the define station is about: these definition and criteria bytes. */
export function definitionSubject(definitionDigest: string, criteriaDigest: string): { kind: "definition"; digest: string } {
  return { kind: "definition", digest: "sha256:" + sha256(jcs({ definition: definitionDigest, criteria: criteriaDigest })) };
}

/**
 * The define loop's `next` route, read from the recorded gate events: a review that advances or needs a person
 * goes to `approve`, and so does a refusal once the rounds are used up. The newest review must be of these bytes.
 * With no recorded review, or after the stop threshold, nothing is asked.
 */
export function routedToApprove(events: ReadonlyArray<{ id: string; data: GateData }>, subject: string): boolean {
  const gates = events.filter((event) => event.data.station === "define")
    .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  const latest = gates.at(-1)?.data;
  if (!latest || latest.stop || (latest.subject as { digest?: unknown } | undefined)?.digest !== subject) return false;
  const refused = (data: GateData) => data.verdict === "refuse" && data.disposition === "blocks";
  return !refused(latest) || gates.filter(({ data }) => refused(data)).length >= reviewRounds;
}

/** The one careful or deep packet a change carries at `define` whose review has routed to `approve`, or null. */
export async function definitionAwaitingApproval(
  base: string,
  commit: string,
  records: string,
  cwd: string,
): Promise<DefinitionAwaitingApproval | null> {
  const root = records.replaceAll("\\", "/").replace(/\/+$/, "");
  const prefix = root === "." ? "packets/" : `${root}/packets/`;
  const read = (filename: string) => git(["show", `${commit}:${filename}`], { cwd });
  const changed = await git(["--literal-pathspecs", "diff", "--name-only", "--no-renames", "-z",
    `${base}...${commit}`, "--", prefix], { cwd });
  const folders = [...new Set(changed.split("\0").filter(Boolean)
    .map((filename) => prefix + (filename.slice(prefix.length).split("/")[0] ?? "")))];
  const waiting: DefinitionAwaitingApproval[] = [];
  for (const folder of folders) {
    // A packet the change left unreadable asks for nothing; it must not stop the proof card.
    try {
      const files = (await git(["--literal-pathspecs", "ls-tree", "-r", "--name-only", "-z", commit, "--", folder + "/"], { cwd }))
        .split("\0");
      if (!["packet.yaml", "definition.md", "criteria.json"].every((name) => files.includes(`${folder}/${name}`))) continue;
      const packet = parseDocument(await read(`${folder}/packet.yaml`), { uniqueKeys: true }).toJS({ maxAliasCount: 100 }) as
        { id?: unknown; title?: unknown; lane?: unknown; stage?: unknown } | null;
      if (typeof packet?.id !== "string" || packet.stage !== "define" ||
          packet.lane !== "careful" && packet.lane !== "deep") continue;
      const criteria = await read(`${folder}/criteria.json`);
      const parsed = JSON.parse(criteria) as { work?: unknown };
      if (!validate("criteria", parsed).ok || parsed.work !== packet.id) continue;
      const events: Array<{ id: string; data: GateData }> = [];
      for (const filename of files.filter((name) => name.startsWith(`${folder}/events/`) && name.endsWith(".json"))) {
        const event = JSON.parse(await read(filename)) as { id: string; type?: unknown; work?: unknown; data?: GateData };
        if (validate("event", event).ok && event.type === "gate" && event.work === packet.id && event.data) {
          events.push({ id: event.id, data: event.data });
        }
      }
      const definition = "sha256:" + sha256(Buffer.from(await read(`${folder}/definition.md`)));
    const digest = "sha256:" + sha256(Buffer.from(criteria));
    if (!routedToApprove(events, definitionSubject(definition, digest).digest)) continue;
    waiting.push({
      work: packet.id,
      title: typeof packet.title === "string" ? packet.title : packet.id,
      definition_digest: definition,
      criteria_digest: digest,
    });
    } catch { continue; }
  }
  return waiting.length === 1 ? waiting[0]! : null;
}
