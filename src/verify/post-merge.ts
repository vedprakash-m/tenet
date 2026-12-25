import { jcs, sha256 } from "../core/hash.js";
import { continuingPromiseImpact, type PromiseScope } from "./continuing-promises.js";

export type PostMergeClaim = {
  id: string; class: string; scope?: string; lifetime?: string;
  window?: { end?: string; sufficient?: boolean };
};
export type PostMergePromise = { id: string; scope: PromiseScope; provingCases: string[]; owner?: string; promotedAt?: string; claimId?: string };
export type PostMergeEvidence = {
  id: string; work?: string; claimId?: string; promiseId?: string; subject?: string; scope?: string;
  source?: string; observedAt?: string; kind?: string; merged?: boolean; sufficient?: boolean; data?: Record<string, unknown>;
};
export type PostMergeWork = {
  id: string; builder?: string; verifier?: string; claims: PostMergeClaim[]; promises: PostMergePromise[];
  definition?: { path: string; digest: string }; packet?: string;
};
export type PostMergeInput = {
  repository: string; defaultBranch: string; commit: string; firstParent: string; at: string; policyRevision?: string;
  history?: "parent-missing" | "not-first-parent";
  integration?: { commit: string; firstParent: string; work: string[]; testedCommit?: string; source: "signed";
    repository: string; defaultBranch: string; evaluationId: string; trusted: boolean; subjectRelation?: "same-tree";
    testedTree?: string; integrationTree?: string };
  work: PostMergeWork[]; changes: { paths?: string[]; areas?: string[] }; evidence: PostMergeEvidence[];
  receipts: string[]; hostAvailable?: boolean;
};
export type PostMergeAssignment = {
  work: string; station: "integrate"; step: "verifier"; attempt: number; card: "verifier";
  inputs: Array<{ name: string; source: string; trust: string; hash: string }>;
  allowed_paths: string[]; budget_tokens: number; deadline: string;
  "x-post-merge": { claim: PostMergeClaim | PostMergePromise; evidence: PostMergeEvidence[]; subject: string;
    testedSubject?: string; subjectRelation?: "same-tree" };
};
export type PostMergeDispatch = {
  key: string; work: string; packet?: string; claim: string; reason: "outcome" | "observation" | "promise";
  subject: string; testedSubject?: string; inputs: PostMergeAssignment["inputs"]; assignment: PostMergeAssignment; policyRevision?: string;
};
export type PostMergeWait = {
  key: string; work?: string; claim?: string; reason: "waiting-recorder" | "waiting-window" | "waiting-host" | "unknown-impact"; at?: string; detail?: string;
};
export type PostMergePlan = {
  dispatches: PostMergeDispatch[];
  waiting: PostMergeWait[];
  abstained: Array<{ work: string; claim: string; reason: "same-builder" | "unknown-builder" }>;
};

const revision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const utc = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) return NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().replace(/\.000Z$/, "Z") === value ? parsed : NaN;
};
const hash = (value: unknown) => "sha256:" + sha256(jcs(value));
const identity = (input: PostMergeInput) => [input.repository, input.defaultBranch, input.commit];
const known = (value: string | undefined): value is string => typeof value === "string" && value.trim().length > 0;
const sameSubject = (input: PostMergeInput) => {
  const integration = input.integration;
  if (!integration) return false;
  if (integration.testedCommit === input.commit) return true;
  return !!integration.testedCommit && revision.test(integration.testedCommit) &&
    integration.subjectRelation === "same-tree" && !!integration.testedTree && revision.test(integration.testedTree) &&
    integration.integrationTree === integration.testedTree;
};

function evidenceFor(input: PostMergeInput, work: string, claim: string, reason: PostMergeDispatch["reason"]): PostMergeEvidence[] {
  const matching = input.evidence.filter((entry) => (entry.work === undefined || entry.work === work) &&
    (reason === "promise" ? entry.promiseId === claim : entry.claimId === claim));
  const distinct = new Map<string, PostMergeEvidence>();
  for (const entry of matching) {
    const { data: _, ...semantic } = entry;
    const key = jcs(semantic);
    const prior = distinct.get(key);
    if (!prior || Object.keys(entry.data ?? {}).length > Object.keys(prior.data ?? {}).length ||
        (Object.keys(entry.data ?? {}).length === Object.keys(prior.data ?? {}).length && jcs(entry) < jcs(prior))) distinct.set(key, entry);
  }
  return [...distinct.values()].sort((a, b) => a.id.localeCompare(b.id) || jcs(a).localeCompare(jcs(b)));
}

function assignment(input: PostMergeInput, work: string, claim: PostMergeClaim | PostMergePromise,
  evidence: PostMergeEvidence[]): PostMergeAssignment {
  const at = utc(input.at);
  const deadline = new Date(at + 60 * 60_000).toISOString().replace(/\.000Z$/, "Z");
  const source = (name: string, value: unknown) => ({ name, source: `event:${name}`, trust: "recorded", hash: hash(value) });
  const definition = input.work.find((entry) => entry.id === work)?.definition;
  return {
    work, station: "integrate", step: "verifier", attempt: 1, card: "verifier",
    inputs: [source("integrated revision", input.commit), definition
      ? { name: "approved definition", source: definition.path, trust: "recorded", hash: definition.digest }
      : source("approved definition", claim),
      source("recorded evidence and observations", evidence)],
    allowed_paths: [], budget_tokens: 20_000, deadline,
    "x-post-merge": { claim, evidence, subject: input.commit,
      ...(input.integration?.testedCommit ? { testedSubject: input.integration.testedCommit } : {}),
      ...(input.integration?.subjectRelation ? { subjectRelation: input.integration.subjectRelation } : {}) },
  };
}

/** Plan from recorded local facts; it neither reads Git nor calls a model or network. */
export function planPostMerge(input: PostMergeInput): PostMergePlan {
  if (!revision.test(input.commit) || !Number.isFinite(utc(input.at))) throw new RangeError("Post-merge planning needs an exact commit and UTC time.");
  const result: PostMergePlan = { dispatches: [], waiting: [], abstained: [] };
  const integration = input.integration;
  if (!revision.test(input.firstParent) || input.firstParent === input.commit || !integration ||
      integration.commit !== input.commit || integration.firstParent !== input.firstParent ||
      integration.work.length === 0 || integration.source !== "signed" || !integration.trusted ||
      integration.repository !== input.repository || integration.defaultBranch !== input.defaultBranch ||
      !known(integration.evaluationId) || !known(input.policyRevision) || !sameSubject(input)) {
    const detail = input.history === "parent-missing" || !revision.test(input.firstParent)
      ? "The integration parent is unavailable; fetch full default-branch history."
      : input.history === "not-first-parent" ? "This commit is not on the default branch's first-parent history."
      : undefined;
    result.waiting.push({ key: hash(["post-merge", ...identity(input), "waiting-recorder"]), reason: "waiting-recorder",
      ...(detail ? { detail } : {}) });
    return result;
  }
  const completed = new Set(input.receipts);
  for (const work of input.work) {
    if (!integration.work.includes(work.id)) continue;
    const independent = (claim: string) => {
      if (!known(work.builder) || !known(work.verifier)) {
        result.abstained.push({ work: work.id, claim, reason: "unknown-builder" });
        return false;
      }
      if (work.builder === work.verifier) {
        result.abstained.push({ work: work.id, claim, reason: "same-builder" });
        return false;
      }
      return true;
    };
    const dispatch = (claim: PostMergeClaim | PostMergePromise, reason: PostMergeDispatch["reason"], evidence: PostMergeEvidence[]) => {
      if (!independent(claim.id)) return;
      const digest = hash([claim, evidence, work.builder, work.verifier, work.packet ?? null, work.definition ?? null,
        integration.testedCommit, integration.subjectRelation ?? null]);
      const key = hash(["post-merge", ...identity(input), work.id, claim.id, reason, digest, input.policyRevision ?? null]);
      if (completed.has(key)) return;
      if (input.hostAvailable === false) {
        result.waiting.push({ key, work: work.id, claim: claim.id, reason: "waiting-host" });
        return;
      }
      const bound = assignment(input, work.id, claim, evidence);
      result.dispatches.push({ key, work: work.id, claim: claim.id, reason, subject: input.commit, inputs: bound.inputs,
        assignment: bound, ...(integration.testedCommit ? { testedSubject: integration.testedCommit } : {}),
        ...(work.packet ? { packet: work.packet } : {}),
        ...(input.policyRevision ? { policyRevision: input.policyRevision } : {}) });
    };
    for (const claim of work.claims) {
      if (!["outcome", "observation"].includes(claim.class)) continue;
      const reason = claim.class === "outcome" ? "outcome" : "observation";
      const evidence = evidenceFor(input, work.id, claim.id, reason);
      const end = claim.window?.end;
      if (end && !Number.isFinite(utc(end))) throw new RangeError(`Invalid observation window for ${claim.id}.`);
      if (end && utc(end) > utc(input.at) && !claim.window?.sufficient && !evidence.some((entry) => entry.sufficient)) {
        if (!independent(claim.id)) continue;
        result.waiting.push({ key: hash(["post-merge", ...identity(input), work.id, claim.id, "waiting-window", end]),
          work: work.id, claim: claim.id, reason: "waiting-window", at: end });
        continue;
      }
      dispatch(claim, reason, evidence);
    }
    for (const promise of work.promises) {
      const evidence = evidenceFor(input, work.id, promise.id, "promise");
      const named = evidence.some((entry) => entry.merged);
      const impact = continuingPromiseImpact(promise.scope, input.changes);
      if (!named && impact === "unaffected") continue;
      if (!named && impact === "unknown") {
        if (!independent(promise.id)) continue;
        result.waiting.push({ key: hash(["post-merge", ...identity(input), work.id, promise.id, "unknown-impact"]),
          work: work.id, claim: promise.id, reason: "unknown-impact" });
        continue;
      }
      dispatch(promise, "promise", evidence);
    }
  }
  result.dispatches.sort((a, b) => a.key.localeCompare(b.key));
  result.waiting.sort((a, b) => a.key.localeCompare(b.key));
  result.abstained.sort((a, b) => a.work.localeCompare(b.work) || a.claim.localeCompare(b.claim));
  return result;
}
