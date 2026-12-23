import { readFile } from "node:fs/promises";
import path from "node:path";
import { catFileBatch, git } from "../core/git.js";
import { sha256 } from "../core/hash.js";
import type { NextAction } from "../views/next.js";
import { APPROVE_DEFINITION, definitionChoices } from "../verify/approval.js";
import { message } from "../core/messages.js";
import { fail } from "../core/output.js";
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
  return [...blobs].map(([name, bytes]): [string, Stored] => {
    try { return [name, JSON.parse(bytes.toString("utf8")) as Stored]; }
    catch {
      const words = message("TN-SCHEMA", { path: name, schema: "records", pointer: "" });
      throw fail("TN-SCHEMA", words.message, words.fix);
    }
  });
}

/** `owner/name` of this clone's forge repository, or null when its origin is not a forge address. */
async function repositoryName(cwd: string): Promise<string | null> {
  const url = await git(["config", "--get", "remote.origin.url"], { cwd }).then((value) => value.trim(), () => "");
  const match = /^(?:[a-z+]+:\/\/(?:[^@/]+@)?[^/]+\/|[^@/:]+@[^:/]+:)([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(url);
  return match?.[1]?.toLowerCase() ?? null;
}

async function fileDigest(identity: Work, name: string): Promise<string | null> {
  return readFile(path.join(identity.directory, name)).then((bytes) => "sha256:" + sha256(bytes), () => null);
}

type Answers = {
  requests: Map<unknown, Stored>;
  decisions: Array<Stored>;
  files: Array<[string, Stored]>;
};

/** This repository's requests about these definition and criteria bytes, and the verified answers to them. */
async function answers(identity: Work): Promise<Answers> {
  const none: Answers = { requests: new Map(), decisions: [], files: [] };
  const files = await decisionFiles(identity.cwd);
  if (!files.length) return none;
  const repository = await repositoryName(identity.cwd);
  const definition = await fileDigest(identity, "definition.md");
  const criteria = await fileDigest(identity, "criteria.json");
  if (!repository || !definition || !criteria) return none;
  const requests = new Map(files.filter(([name, value]) => name.startsWith("decisions/requests/") &&
    value.decision_name === APPROVE_DEFINITION && String(value.repository).toLowerCase() === repository &&
    value.target === identity.packet.id && value.definition_digest === definition &&
    value.criteria_digest === criteria).map(([, value]) => [value.request_id, value]));
  const decisions = files.flatMap(([name, value]) => {
    const proof = value.proof as { strength?: unknown } | undefined;
    const subject = value.subject as { digest?: unknown } | undefined;
    return /^decisions\/[a-f0-9]{64}\.json$/.test(name) && requests.has(value.request_id) &&
      value.name === APPROVE_DEFINITION && value.target === identity.packet.id && subject?.digest === definition &&
      value["x-criteria-digest"] === criteria &&
      (proof?.strength === "forge-verified" || proof?.strength === "person-present") ? [value] : [];
  });
  return { requests, decisions, files };
}

/**
 * The recorder's verified approvals of this work's current definition and criteria, in the shape of the local
 * `decision.made` event. An answer about other bytes is not returned, so a changed definition cancels it.
 */
export async function recordedDefinitionApprovals(identity: Work): Promise<Event[]> {
  return (await answers(identity)).decisions.filter((value) => value.kind === "approve").map((value): Event => ({
    id: String(value.request_id), prev: [], type: "decision.made", work: identity.packet.id, time: "",
    by: String(value.actor),
    data: {
      name: APPROVE_DEFINITION, request: value.request_id,
      definition_digest: (value.subject as { digest: string }).digest, criteria_digest: value["x-criteria-digest"],
      ...(value["x-assurance"] === "detected" ? { assurance: "detected" } : {}),
    },
  })).sort((left, right) => left.id < right.id ? -1 : 1);
}

/** The Owner's verified stop or revise on these bytes, if that is what they answered. */
export async function recordedDefinitionRefusal(identity: Work): Promise<"stop" | "revise" | null> {
  const choice = (await answers(identity)).decisions.find((value) => value.kind === "choose")?.choice_id;
  const label = definitionChoices.find(({ id }) => id === choice)?.label;
  return label === "stop" || label === "revise" ? label : null;
}

/**
 * The recorder's newest request still open for this work's current definition and criteria, as the Owner was
 * shown it. They answer it on the pull request, so it has no local command.
 */
async function openDefinitionRequest(identity: Work): Promise<NextAction | null> {
  const { requests, decisions, files } = await answers(identity);
  if (decisions.length) return null;
  const shown = files.filter(([name, value]) => name.startsWith("decisions/presentations/") && requests.has(value.request_id))
    .map(([, value]) => value).sort((left, right) => Date.parse(String(left.presented_at)) - Date.parse(String(right.presented_at)));
  const request = requests.get(shown.at(-1)?.request_id);
  if (!request) return null;
  return {
    who: "Owner",
    action: "decide",
    command: null,
    request: {
      id: String(request.request_id), name: APPROVE_DEFINITION, options: definitionChoices.map(({ label }) => label),
      evaluation: String(request.evaluation_id),
    },
  };
}

/** Puts the recorder's open request where the Owner's other open requests are, or in place of the agent's next step. */
export async function withDefinitionRequest<T extends { next_actions: NextAction[] }>(
  identity: Work, projected: T,
): Promise<T> {
  const { stage, lane } = identity.packet;
  if (!projected.next_actions.length || stage !== "define" || lane !== "careful" && lane !== "deep") return projected;
  const request = await openDefinitionRequest(identity);
  if (request) return { ...projected, next_actions: [...projected.next_actions.filter((action) => action.request), request] };
  if ((await recordedDefinitionApprovals(identity)).some((event) => event.data?.assurance === "detected")) {
    return { ...projected, next_actions: [...projected.next_actions,
      { who: "recorder", action: "approval-detected-only", command: null }] };
  }
  return projected;
}
