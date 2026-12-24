import { readFile } from "node:fs/promises";
import path from "node:path";
import { catFileBatch, git } from "../core/git.js";
import { sha256 } from "../core/hash.js";
import type { NextAction } from "../views/next.js";
import { APPROVE_DEFINITION, definitionChoices } from "../verify/approval.js";
import { policyDigestAt } from "../verify/policy-digest.js";
import { ANSWER_FILE, hasDelegatedAnswer as claimedDelegation, definitionRecords, overallVerdict, type DefinitionRecord, type Stored, type Verdict } from "../verify/definition-answers.js";
import { message } from "../core/messages.js";
import { fail } from "../core/output.js";
import type { Event } from "../types/generated.js";
import { loadPolicy } from "../policy/index.js";
import type { WorkIdentity } from "./records.js";

type Work = Pick<WorkIdentity, "cwd" | "directory" | "packet">;

/** The recorder's decision and answer files in the local copy of `refs/tenet/records`, or none before it is fetched. */
async function decisionFiles(cwd: string): Promise<Array<[string, Stored]>> {
  const tip = await git(["rev-parse", "--verify", "--quiet", "refs/tenet/records^{commit}"], { cwd })
    .then((value) => value.trim(), () => "");
  if (!tip) return [];
  const names = (await git(["ls-tree", "-r", "--name-only", "-z", tip, "--", "decisions/", "observations/"], { cwd }))
    .split("\0").filter((name) => name.startsWith("decisions/") || ANSWER_FILE.test(name));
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
export async function repositoryName(cwd: string): Promise<string | null> {
  const url = await git(["config", "--get", "remote.origin.url"], { cwd }).then((value) => value.trim(), () => "");
  const match = /^(?:[a-z+]+:\/\/(?:[^@/]+@)?[^/]+\/|[^@/:]+@[^:/]+:)([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(url);
  return match?.[1]?.toLowerCase() ?? null;
}

async function fileDigest(identity: Work, name: string): Promise<string | null> {
  return readFile(path.join(identity.directory, name)).then((bytes) => "sha256:" + sha256(bytes), () => null);
}

/** One answer to a request about these bytes. `time` is the forge's, and null when nothing records it. */
type Answer = { verdict: Verdict; time: number | null; approval?: Event };
type Answers = { requests: Map<unknown, Stored>; answers: Answer[]; records: DefinitionRecord[]; files: Array<[string, Stored]> };

function asEvent(identity: Work, value: Stored, key: string): Event {
  return {
    id: String(value.request_id), prev: [], type: "decision.made", work: identity.packet.id, time: "",
    by: String(value.actor),
    data: {
      name: APPROVE_DEFINITION, option: "approve", request: value.request_id,
      decision_key: key,
      definition_digest: (value.subject as { digest: string }).digest, criteria_digest: value["x-criteria-digest"],
      ...(value["x-assurance"] === "detected" ? { assurance: "detected" } : {}),
    },
  };
}

/**
 * The `tenet.yaml` of the default branch as this clone last saw it. The packet does not choose it: its own change
 * could then pick the policy its grant is compared with. With none, a delegated answer does not count here.
 */
async function targetPolicyDigest(identity: Work): Promise<string | undefined> {
  for (const ref of ["refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master"]) {
    const commit = await git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`], { cwd: identity.cwd })
      .then((value) => value.trim(), () => "");
    if (commit) return policyDigestAt(identity.cwd, commit);
  }
  return undefined;
}

/** This repository's requests about these definition and criteria bytes, and the valid answers to them. */
async function recordedAnswers(identity: Work): Promise<Answers> {
  const none: Answers = { requests: new Map(), answers: [], records: [], files: [] };
  const files = await decisionFiles(identity.cwd);
  if (!files.length) return none;
  const repository = await repositoryName(identity.cwd);
  const definition = await fileDigest(identity, "definition.md");
  const criteria = await fileDigest(identity, "criteria.json");
  if (!repository || !definition || !criteria) return none;

  // Only a bare "person-present" depends on the level, so the policy is read only when one is there. A policy that
  // cannot be read proves nothing about the level.
  const claimed = files.some(([, value]) => [value, (value.data as { candidate?: Stored } | undefined)?.candidate]
    .some((entry) => (entry?.proof as { strength?: unknown } | undefined)?.strength === "person-present"));
  const level = claimed ? await loadPolicy({ cwd: identity.cwd }).then((policy) => policy.level,
    (error: { code?: string }) => error.code === "TN-POLICY-MISSING" ? "observe" : "assure") : undefined;

  const { requests, answers: records } = definitionRecords({ files, repository, target: identity.packet.id,
    definition, criteria, level,
    policyDigest: claimedDelegation(files) ? await targetPolicyDigest(identity) : undefined,
    // No forge here: the recorder's kept authorship check stands (`x-delegation-authorship`).
    authorship: "kept-by-recorder" });
  const answers = records.map(({ verdict, time, value, file }): Answer => ({ verdict, time,
    ...(verdict === "approve" && file ? { approval: asEvent(identity, value, file) } : {}) }));
  return { requests, answers, records, files };
}

/** The latest answer. */
function latest(answers: Answers): Omit<Answer, "time"> | null {
  const verdict = overallVerdict(answers.records);
  if (!verdict) return null;
  if (verdict !== "approve") return { verdict };
  const times = answers.answers.map(({ time }) => time);
  const last = new Set(answers.answers.map((answer) => answer.verdict)).size > 1 ? Math.max(...times.map(Number)) : null;
  const approval = answers.answers.find((answer) => answer.approval && (last === null || answer.time === last))?.approval;
  return approval ? { verdict: "approve", approval } : { verdict: "unproven" };
}

/**
 * Whether a local approval may count. At `verify` and `assure`, `tenet decide` takes one only for a request that
 * allows local proof, so an approval found without such a request is not one: the Owner answers on the forge.
 * The request must be about the same thing: the same name and the same definition and criteria bytes.
 */
export async function localApprovalCounts(identity: Work, events: readonly Event[], approval: Event): Promise<boolean> {
  // Without a policy file no level has been chosen, so the default one, observe, applies.
  const level = await loadPolicy({ cwd: identity.cwd }).then((policy) => policy.level, (error: { code?: string }) => {
    if (error.code !== "TN-POLICY-MISSING") throw error;
    return "observe";
  });
  return !["verify", "assure"].includes(level ?? "") || events.some((event) =>
    event.type === "decision.requested" && event.id === approval.data?.request && event.data?.proof === "local" &&
    event.data.name === approval.data?.name &&
    (["definition_digest", "criteria_digest"] as const).every((key) =>
      typeof approval.data?.[key] === "string" && event.data?.[key] === approval.data[key]));
}

export type DefinitionAnswer = { verdict: Verdict | null; approval?: Event };

export async function sharedApprovalRef(identity: Work): Promise<{ request_id: string; decision_key: string } | null> {
  const answers = await recordedAnswers(identity);
  const recorded = latest(answers);
  if (recorded?.verdict !== "approve") return null;
  const approvals = answers.answers.filter((answer) => answer.verdict === "approve" && answer.approval);
  if (approvals.length > 1 && approvals.some(({ time }) => time === null)) return null;
  const time = Math.max(...approvals.map((answer) => answer.time ?? 0));
  const newest = approvals.filter((answer) => answer.time === time);
  if (approvals.length > 1 && newest.length !== 1) return null;
  const approval = approvals.length > 1 ? newest[0]?.approval : recorded.approval;
  const request = approval?.data?.request;
  const key = approval?.data?.decision_key;
  return typeof request === "string" && /^sha256:[a-f0-9]{64}$/.test(request) &&
    typeof key === "string" && /^[a-f0-9]{64}$/.test(key) ? { request_id: request, decision_key: key } : null;
}

/**
 * The one check of whether the definition and criteria now on disk are approved, for every reader of an
 * approval. `events` are the packet's local events, oldest first. An answer about other bytes is ignored.
 * A local event and a recorded answer carry different clocks, so neither can be shown to be later: any stop,
 * revise or unproven answer on either side wins over an approval.
 */
export async function definitionAnswer(identity: Work, events: readonly Event[]): Promise<DefinitionAnswer> {
  const definition = await fileDigest(identity, "definition.md");
  const criteria = await fileDigest(identity, "criteria.json");
  const event = [...events].reverse().find((item) => item.type === "decision.made" &&
    item.data?.name === APPROVE_DEFINITION && item.data.definition_digest === definition &&
    item.data.criteria_digest === criteria);
  const option = event?.data?.option;
  const local = !event || !definition || !criteria ||
      option === "approve" && !await localApprovalCounts(identity, events, event) ? null :
    option === "approve" ? { verdict: "approve" as const, approval: event } :
    { verdict: option === "stop" || option === "revise" ? option as "stop" | "revise" : "unproven" as const };
  const recorded = latest(await recordedAnswers(identity));
  const given: DefinitionAnswer[] = [local, recorded].filter((value) => value !== null);
  const refused = (["stop", "revise", "unproven"] as const).find((word) => given.some(({ verdict }) => verdict === word));
  if (refused) return { verdict: refused };
  return given[0] ?? { verdict: null };
}

/**
 * The recorder's newest request still open for this work's current definition and criteria, as the Owner was
 * shown it. They answer it on the pull request, so it has no local command.
 */
async function openDefinitionRequest(identity: Work): Promise<NextAction | null> {
  const { requests, answers, files } = await recordedAnswers(identity);
  if (answers.length) return null;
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
  identity: Work, events: readonly Event[], projected: T,
): Promise<T> {
  const { stage, lane } = identity.packet;
  if (!projected.next_actions.length || stage !== "define" || lane !== "careful" && lane !== "deep") return projected;
  const request = await openDefinitionRequest(identity);
  if (request) return { ...projected, next_actions: [...projected.next_actions.filter((action) => action.request), request] };
  if ((await definitionAnswer(identity, events)).approval?.data?.assurance === "detected") {
    return { ...projected, next_actions: [...projected.next_actions,
      { who: "recorder", action: "approval-detected-only", command: null }] };
  }
  return projected;
}
