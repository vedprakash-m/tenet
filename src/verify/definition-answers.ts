/**
 * Whether a recorded answer to a definition-approval request is valid. The one check, shared by the local reader
 * (`src/work/approvals.ts`) and by approvals by risk.
 */
import type { Decision } from "../types/generated.js";
import { APPROVE_DEFINITION, definitionChoices } from "./approval.js";
import { decisionRecordFilter, makeRequest, type DecisionRequestInput } from "./decisions.js";
import { delegationGiverAccount, storedDelegationAllows, type DelegationHealthContext } from "./delegation-replies.js";
import { attributedStrength, storedDecisionValid } from "./person-present.js";

export type Stored = Record<string, unknown>;
export type Verdict = "approve" | "stop" | "revise" | "unproven";
/**
 * One answer. `time` is the forge's, and null when nothing records it. `file` is the key of its decision file, and
 * null for an answer kept only beside its observation; `kept` says that observation is one the recorder writes.
 */
export type DefinitionRecord = { verdict: Verdict; time: number | null; value: Stored; file: string | null; kept: boolean;
  /** For an answer that only a delegation allows: who gave it. Giver and receiver are one person. */
  giver?: string };
export type DefinitionRecords = { requests: Map<unknown, Stored>; answers: DefinitionRecord[] };

/** What the recorder keeps of each answer on a pull request. */
export const ANSWER_FILE = /^observations\/pr-\d+\/([a-f0-9]{64})\.json$/;
const DECISION_FILE = /^decisions\/([a-f0-9]{64})\.json$/;

/** A request counts only as the recorder made it: its ID is the hash of what it says. */
function genuine(request: Stored): boolean {
  const { request_id: id, ...input } = request;
  try { return makeRequest(input as unknown as DecisionRequestInput).request_id === id; }
  catch { return false; }
}

/**
 * What a reader knows about who wrote the change. A delegated approval counts only when neither giver nor receiver is
 * the author, a committer or a bot, and both are still owners.
 * - facts: the reader checks this itself, against the target branch's owners.
 * - "kept-by-recorder": a local reader has no forge; it relies on the check the recorder kept with the answer
 *   (`x-delegation-authorship`).
 * - "unknown": nothing says, so a delegated approval does not count.
 */
export type Authorship = Omit<DelegationHealthContext, "policyRevision" | "policyDigest"> | "kept-by-recorder" | "unknown";

/** Whether a recorded answer or candidate anywhere in these files was given under a delegation. */
export function hasDelegatedAnswer(files: Array<[string, Stored]>): boolean {
  return files.some(([, value]) => {
    const data = value.data as { candidate?: Stored } | undefined;
    return typeof value["x-delegation"] === "string" || typeof data?.candidate?.["x-delegation"] === "string";
  });
}

/** Who wrote the change, from the forge; the committers are asked for only when a delegated answer is there. */
export async function authorshipFacts(files: Array<[string, Stored]>, input: {
  owners: DelegationHealthContext["owners"]; bots: NonNullable<DelegationHealthContext["bots"]>;
  author?: string | undefined; committers?: (() => Promise<readonly string[] | undefined>) | undefined;
}): Promise<Authorship> {
  if (!hasDelegatedAnswer(files)) return "unknown";
  const committers = await input.committers?.().catch(() => undefined);
  if (!input.author || !committers) return "unknown";
  return { owners: input.owners, bots: input.bots, author: input.author, committers };
}

/**
 * Whether this account may answer the request: it holds the right, or a valid grant from a holder allowed it at the
 * time of the answer. Only an approval needs authorship: a delegated stop or revise is not set aside for lack of it.
 */
export function mayAnswer(files: Array<[string, Stored]>, repository: string, request: Stored, value: Stored,
  time: number | null, authorship: Authorship, policyDigest: string | undefined): boolean {
  const holders = holdersOf(request);
  if (holders.includes(String(value.actor))) return true;
  const proof = value.proof as { strength?: unknown } | undefined;
  if (!storedDelegationAllows(files, repository, String(request.decision_name ?? request.decision_kind),
    String(request.work), policyDigest, holders, value, time,
    proof?.strength === "person-present" ? "person-present" : "forge-verified")) return false;
  const approving = value.kind === "approve" ||
    definitionChoices.find(({ id }) => id === value.choice_id)?.label === "approve";
  if (!approving || authorship === "kept-by-recorder") return true;
  const pr = Number(/^pr-([1-9]\d*)$/.exec(String(request.work))?.[1]);
  return authorship !== "unknown" && !!pr && delegationGiverAccount(files, repository, pr, value as unknown as Decision,
    new Date(time!).toISOString(), { ...authorship, policyRevision: String(request.policy_revision), policyDigest }) !== undefined;
}

const holdersOf = (request: Stored): string[] => Array.isArray(request.allowed_actors) ?
  request.allowed_actors.filter((id): id is string => typeof id === "string") : [];

/** This repository's requests about these definition and criteria bytes, and the valid answers to them. */
export function definitionRecords(input: {
  files: Array<[string, Stored]>; repository: string; target: string; definition: string; criteria: string;
  level: string | undefined; authorship: Authorship;
  /** `policyDigestAt` of the current target commit. */
  policyDigest: string | undefined;
}): DefinitionRecords {
  const { files, repository, target, definition, criteria, level, authorship, policyDigest } = input;
  const active = decisionRecordFilter(files, repository);
  const requests = new Map(files.filter(([name, value]) => name.startsWith("decisions/requests/") &&
    value.decision_name === APPROVE_DEFINITION && value.decision_kind === "approve" &&
    /^pr-[1-9]\d*$/.test(String(value.work)) && String(value.repository).toLowerCase() === repository &&
    value.target === target && value.definition_digest === definition &&
    value.criteria_digest === criteria && genuine(value)).map(([, value]) => [value.request_id, value]));
  const presentations = files.filter(([name]) => name.startsWith("decisions/presentations/")).map(([, value]) => value);

  /** The giver of the grant behind a delegated answer; a holder answers in their own right. */
  const giverOf = (value: Stored): { giver?: string } => {
    const request = requests.get(value.request_id);
    if (!request || holdersOf(request).includes(String(value.actor))) return {};
    const grant = files.find(([name, entry]) => name.startsWith("decisions/delegations/") &&
      entry.kind === "delegation-grant" && entry.id === value["x-delegation"])?.[1];
    const actor = (grant?.decision as { actor?: unknown } | undefined)?.actor;
    return typeof actor === "string" ? { giver: actor } : {};
  };

  /** The verdict this decision gives, if it matches its request, its presentation and who may answer. */
  const verdict = (value: Stored, time: number | null): Verdict | null => {
    const request = requests.get(value.request_id);
    const proof = value.proof as { strength?: unknown } | undefined;
    const subject = value.subject as { digest?: unknown } | undefined;
    if (!request || value.name !== APPROVE_DEFINITION || value.target !== target ||
        subject?.digest !== definition || value["x-criteria-digest"] !== criteria ||
        value.evaluation_id !== request.evaluation_id ||
        !mayAnswer(files, repository, request, value, time, authorship, policyDigest) ||
        !attributedStrength(proof?.strength, level) ||
        !storedDecisionValid(files, value, { repository, level }) ||
        !presentations.some((shown) => shown.request_id === value.request_id &&
          shown.evaluation_id === request.evaluation_id && shown.work === request.work &&
          String(shown.repository).toLowerCase() === repository)) return null;
    if (value.kind === "approve") return "approve";
    const label = definitionChoices.find(({ id }) => id === value.choice_id)?.label;
    return value.kind === "choose" && (label === "stop" || label === "revise") ? label : null;
  };

  // The forge's time of each answer is kept beside it, under the same key as the decision it produced.
  const observed = files.flatMap(([name, value]) => {
    const match = ANSWER_FILE.exec(name);
    const data = value.data as { candidate?: Stored; observation?: { created_at?: unknown } } | undefined;
    const time = Date.parse(String(data?.observation?.created_at));
    return match && data ? [{ key: match[1]!, candidate: data.candidate, time: Number.isFinite(time) ? time : null,
      kept: value.kind === "decision-observation" }] : [];
  });
  const answers: DefinitionRecord[] = [];
  for (const [name, value] of files) {
    const key = DECISION_FILE.exec(name)?.[1];
    const time = observed.find((item) => item.key === key)?.time ?? null;
    const given = key && active(key) ? verdict(value, time) : null;
    if (!key || !given) continue;
    answers.push({ verdict: given, time, value, file: key, kept: true, ...giverOf(value) });
  }
  // An answer that disagrees with an earlier one gets no decision file, but it still happened.
  for (const { key, candidate, time, kept } of observed) {
    if (files.some(([name]) => name === `decisions/${key}.json`) || !candidate || !active(key)) continue;
    const given = verdict(candidate, time);
    if (given) answers.push({ verdict: given, time, value: candidate, file: null, kept, ...giverOf(candidate) });
  }
  return { requests, answers };
}

/** The latest verdict. Answers that differ and cannot be ordered give none, and an approval needs a decision file. */
export function overallVerdict(answers: readonly DefinitionRecord[]): Verdict | null {
  if (!answers.length) return null;
  let newest = answers;
  if (new Set(answers.map(({ verdict }) => verdict)).size > 1) {
    if (answers.some(({ time }) => time === null)) return "unproven";
    const last = Math.max(...answers.map(({ time }) => time!));
    newest = answers.filter(({ time }) => time === last);
    if (new Set(newest.map(({ verdict }) => verdict)).size > 1) return "unproven";
  }
  if (newest[0]!.verdict !== "approve") return newest[0]!.verdict;
  return newest.some(({ file }) => file !== null) ? "approve" : "unproven";
}
