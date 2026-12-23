import { readFile } from "node:fs/promises";
import path from "node:path";
import { catFileBatch, git } from "../core/git.js";
import { sha256 } from "../core/hash.js";
import type { NextAction } from "../views/next.js";
import { APPROVE_DEFINITION } from "../verify/approval.js";
import type { Event } from "../types/generated.js";
import type { WorkIdentity } from "./records.js";

type Work = Pick<WorkIdentity, "cwd" | "directory" | "packet">;

type Stored = Record<string, unknown>;

/** The recorder's decision files in the local copy of `refs/tenet/records`, or none before it is fetched. */
async function decisionFiles(cwd: string): Promise<Array<[string, Stored]>> {
  const tip = await git(["rev-parse", "--verify", "--quiet", "refs/tenet/records^{commit}"], { cwd })
    .then((value) => value.trim(), () => "");
  if (!tip) return [];
  const names = (await git(["ls-tree", "-r", "--name-only", "-z", tip, "--", "decisions/"], { cwd }))
    .split("\0").filter(Boolean);
  const blobs = await catFileBatch(tip, names, { cwd, allowMissing: true });
  return [...blobs].flatMap(([name, bytes]): Array<[string, Stored]> => {
    try { return [[name, JSON.parse(bytes.toString("utf8")) as Stored]]; }
    catch { return []; }
  });
}

async function fileDigest(identity: Work, name: string): Promise<string | null> {
  return readFile(path.join(identity.directory, name)).then((bytes) => "sha256:" + sha256(bytes), () => null);
}

/**
 * The recorder's verified approvals of this work's current definition and criteria, in the shape of the local
 * `decision.made` event. An answer about other bytes is not returned, so a changed definition cancels it.
 */
export async function recordedDefinitionApprovals(identity: Work): Promise<Event[]> {
  const files = await decisionFiles(identity.cwd);
  if (!files.length) return [];
  const definition = await fileDigest(identity, "definition.md");
  const criteria = await fileDigest(identity, "criteria.json");
  const asked = new Set(files.filter(([name, value]) => name.startsWith("decisions/requests/") &&
    value.decision_name === APPROVE_DEFINITION && value.target === identity.packet.id &&
    value.definition_digest === definition && value.criteria_digest === criteria).map(([, value]) => value.request_id));
  return files.flatMap(([name, value]): Event[] => {
    const proof = value.proof as { strength?: unknown } | undefined;
    const subject = value.subject as { digest?: unknown } | undefined;
    if (!/^decisions\/[a-f0-9]{64}\.json$/.test(name) || !asked.has(value.request_id) ||
        value.kind !== "approve" || value.name !== APPROVE_DEFINITION || value.target !== identity.packet.id ||
        subject?.digest !== definition || value["x-criteria-digest"] !== criteria ||
        proof?.strength !== "forge-verified" && proof?.strength !== "person-present") return [];
    return [{
      id: String(value.request_id), prev: [], type: "decision.made", work: identity.packet.id, time: "",
      by: String(value.actor),
      data: { name: APPROVE_DEFINITION, request: value.request_id, definition_digest: definition, criteria_digest: criteria },
    }];
  }).sort((left, right) => left.id < right.id ? -1 : 1);
}

/**
 * The recorder's newest `approve-definition` request still open for this work's current definition and criteria,
 * as the Owner was shown it. They answer it on the pull request, so it has no local command.
 */
async function openDefinitionRequest(identity: Work, now = new Date()): Promise<NextAction | null> {
  const { packet } = identity;
  if (packet.stage !== "define" || packet.lane !== "careful" && packet.lane !== "deep") return null;
  const files = await decisionFiles(identity.cwd);
  const definition = await fileDigest(identity, "definition.md");
  const criteria = await fileDigest(identity, "criteria.json");
  if (!definition || !criteria) return null;
  const requests = new Map(files.filter(([name, value]) => name.startsWith("decisions/requests/") &&
    value.decision_name === APPROVE_DEFINITION && value.target === packet.id &&
    value.definition_digest === definition && value.criteria_digest === criteria &&
    Date.parse(String(value.expires_at)) > now.getTime()).map(([, value]) => [value.request_id, value]));
  const shown = files.filter(([name, value]) => name.startsWith("decisions/presentations/") && requests.has(value.request_id))
    .map(([, value]) => value).sort((left, right) => Date.parse(String(left.presented_at)) - Date.parse(String(right.presented_at)));
  const request = requests.get(shown.at(-1)?.request_id);
  if (!request || (await recordedDefinitionApprovals(identity)).length) return null;
  return {
    who: "Owner",
    action: "decide",
    command: null,
    request: {
      id: String(request.request_id), name: APPROVE_DEFINITION, options: ["approve"],
      evaluation: String(request.evaluation_id), expires: String(request.expires_at),
    },
  };
}

/** Puts the recorder's open request where the Owner's other open requests are, or in place of the agent's next step. */
export async function withDefinitionRequest<T extends { next_actions: NextAction[] }>(
  identity: Work, projected: T, now = new Date(),
): Promise<T> {
  if (!projected.next_actions.length) return projected;
  const request = await openDefinitionRequest(identity, now);
  if (!request) return projected;
  const others = projected.next_actions.filter((action) => action.request);
  return { ...projected, next_actions: [...others, request] };
}
