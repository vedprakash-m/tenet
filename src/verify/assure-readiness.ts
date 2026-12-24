/**
 * What `level: assure` needs before it may be turned on or given credit (tech spec CI §6, `ci/assure.md`):
 * a supported standard, an external holdout check, a registered security key, two signed approvals of the current
 * vision bytes on two UTC dates, a signed observation of the holdout check for the tested revision, and, when the
 * change turns the level on, a signed activation decision. Whatever cannot be read is missing.
 * It reads stored records and signed evidence only; it never reads the external cases.
 */
import { parse } from "yaml";
import { catFileBatch, git } from "../core/git.js";
import { jcs, sha256 } from "../core/hash.js";
import { signReceipt, verifyReceipt, type ReceiptKey, type SignedReceipt } from "../core/sign.js";
import { actionsAppId, supportsAssure } from "../policy/modes.js";
import type { Policy } from "../policy/types.js";
import { decisionRevision, makeRequest, type DecisionProof, type DecisionRequest, type DecisionRequestInput } from "./decisions.js";
import { evidenceFilePath, keepEvidence } from "./evidence.js";
import type { ExternalHoldoutCheck } from "./forge.js";
import {
  keyChallengePaths, securityKeyTypes, verifyStoredKeyDecision, visionRatified, type KeyOwner,
} from "./person-present.js";
import { policyDigestAt } from "./policy-digest.js";
import type { RecordsStore } from "./records.js";

/** The paths of the change that turns `assure` on: the target of its `change-policy` request. */
export const activationTarget = "tenet.yaml";
const activationMissing = "a signed change-policy approval of this change (activation)";

export type AssureReadinessInput = {
  /** The policy to be in force: the proposed one during activation, the protected target's afterwards. */
  policy: { standard?: string | undefined;
    holdout?: { mode?: string | undefined; check?: string | undefined; app?: number | undefined } | undefined };
  /** Who may answer: the protected target's, never the change's. */
  owners: readonly KeyOwner[];
  bots: readonly { forge_accounts?: readonly string[] }[];
  repository: string;
  tested_commit: string;
  /** The digest of the protected target's policy. */
  policy_digest: string;
  /** The digest of the vision bytes at the tested revision, or null when there is no readable vision. */
  vision_digest: string | null;
  /** Kept decision records: requests, presentations, challenges, filed decisions and observations. */
  files: Readonly<Record<string, string>>;
  evidence?: RecordsStore | undefined;
  /** Null when the live recorder could not establish a current success. */
  currentHoldoutCheck?: number | null;
  /** The protected key that the attest job signs with. */
  verifyKey?: ReceiptKey | undefined;
  /** Set when the change turns `assure` on: the head and target revision an activation decision must be about. */
  activation?: { head: string; base: string } | undefined;
};

export type HoldoutBinding = { repository: string; tested_commit: string; policy_digest: string; check: string };

/**
 * The signed result of the pinned external check on the tested commit. `isolation: "declared"` is the Owner's
 * declaration that the builder cannot read the check's source or cases; it is not proven. `app_id` is the forge App that
 * made check run `check_run_id`.
 */
export function holdoutReceipt(binding: HoldoutBinding,
  outcome: { complete: boolean; passed: boolean; isolation: "declared"; check_run_id: number; app_id: number }) {
  return {
    schema_version: 1,
    id: `external-holdout-${outcome.check_run_id}`,
    kind: "observation",
    method: "holdout",
    subject_digest: `sha256:${sha256(jcs(binding))}`,
    observation: { type: "external-holdout", ...binding, ...outcome },
  };
}

/** Each completed check run has its own immutable observation. */
export function holdoutStorePath(binding: HoldoutBinding, checkId: number): string {
  return `refs/tenet/evidence/sha256:${sha256(jcs(binding))}/external-holdout-${checkId}.json`;
}

export async function keepHoldoutObservation(binding: HoldoutBinding, appId: number, result: ExternalHoldoutCheck,
  store: RecordsStore, key: ReceiptKey, wait?: () => Promise<unknown>): Promise<boolean> {
  const receipt = holdoutReceipt(binding, {
    complete: true, passed: result.passed, isolation: "declared", check_run_id: result.id, app_id: appId,
  });
  return keepEvidence(store, signReceipt(receipt, key), wait);
}

async function holdoutProblem(input: AssureReadinessInput, check: string, app: number): Promise<string | null> {
  const binding: HoldoutBinding = { repository: input.repository, tested_commit: input.tested_commit,
    policy_digest: input.policy_digest, check };
  const absent = `a signed observation of the external holdout check "${check}" for this revision and target policy`;
  if (input.currentHoldoutCheck === null) return absent;
  if (!input.evidence?.readDirectory || !input.verifyKey) return `${absent} (no evidence store or verification key)`;
  try {
    const directory = `sha256:${sha256(jcs(binding))}`;
    const { files } = await input.evidence.readDirectory(directory);
    const newest = Object.keys(files).flatMap((name) => {
      const id = /^external-holdout-(\d+)\.json$/.exec(name.slice(directory.length + 1))?.[1];
      return name.startsWith(directory + "/") && id ? [{ name, id: BigInt(id) }] : [];
    }).sort((a, b) => a.id === b.id ? 0 : a.id > b.id ? -1 : 1);
    const latest = newest[0];
    if (!latest || latest.id === newest[1]?.id || latest.id <= 0 || latest.id > BigInt(Number.MAX_SAFE_INTEGER) ||
        input.currentHoldoutCheck !== undefined && latest.id !== BigInt(input.currentHoldoutCheck)) return absent;
    const id = Number(latest.id);
    const expected = holdoutStorePath(binding, id);
    if (latest.name !== evidenceFilePath(expected)) return absent;
    const signed = JSON.parse(files[latest.name]!) as SignedReceipt;
    if (signed.envelope?.store_path !== expected ||
        !verifyReceipt({ receipt: signed.receipt, envelope: signed.envelope, public_key: input.verifyKey }).valid) {
      return `${absent} (the signature cannot be verified)`;
    }
    const observed = (signed.receipt as { observation?: Record<string, unknown> }).observation ?? {};
    if (observed.type !== "external-holdout" || observed.repository !== binding.repository ||
        observed.tested_commit !== binding.tested_commit || observed.policy_digest !== binding.policy_digest ||
        observed.check !== binding.check) return `${absent} (the observation is about something else)`;
    if (observed.complete !== true || observed.passed !== true || observed.isolation !== "declared") {
      return `${absent} (it does not say the check completed and passed, with its isolation declared)`;
    }
    if (observed.check_run_id !== id) return `${absent} (it names a different check run)`;
    if (observed.app_id !== app) return `${absent} (the check run was not made by the pinned App ${app})`;
    return null;
  } catch {
    return `${absent} (unreadable)`;
  }
}

function parsed(files: AssureReadinessInput["files"], prefix: string): Array<[string, Record<string, unknown>]> {
  return Object.entries(files).flatMap(([name, bytes]): Array<[string, Record<string, unknown>]> => {
    if (!name.startsWith(prefix)) return [];
    try {
      const value = JSON.parse(bytes) as unknown;
      return value && typeof value === "object" && !Array.isArray(value) ? [[name, value as Record<string, unknown>]] : [];
    } catch { return []; }
  });
}

type Observed = { request_id?: unknown; candidate?: Record<string, unknown>; observation?: Record<string, unknown> };

function requestOf(files: AssureReadinessInput["files"], id: unknown): DecisionRequest | null {
  if (typeof id !== "string") return null;
  try {
    const value = JSON.parse(files[`decisions/requests/${id}.json`] ?? "") as DecisionRequest;
    return makeRequest(value).request_id === id && value.request_id === id ? value : null;
  } catch { return null; }
}

/**
 * The signed answers to requests of one name that still verify under the protected target's owners, keys and bots.
 * Authorship is what was recorded when the answer arrived; unknown authorship verifies nothing at `assure`.
 */
function signedAnswers(input: AssureReadinessInput, name: DecisionRequestInput["decision_name"]) {
  const observations = parsed(input.files, "observations/").map(([, value]) => value.data as Observed | undefined)
    .filter((value): value is Observed => !!value);
  const presentations = parsed(input.files, "decisions/presentations/").map(([, value]) => value);
  return parsed(input.files, "decisions/").flatMap(([file, decision]) => {
    if (!/^decisions\/[a-f0-9]{64}\.json$/u.test(file)) return [];
    const request = requestOf(input.files, decision.request_id);
    const actor = decision.actor;
    if (!request || request.decision_name !== name || request.repository !== input.repository ||
        typeof actor !== "string") return [];
    const presented = presentations.find((shown) => shown.request_id === request.request_id) as
      { proof?: { pr_author?: unknown } } | undefined;
    const about = observations.filter((item) => item.request_id === request.request_id);
    const seen = about.find((item) => item.candidate?.actor === actor && item.candidate.sig === decision.sig);
    let challenge: unknown;
    try {
      challenge = (JSON.parse(input.files[keyChallengePaths(request, actor).issued] ?? "") as { challenge?: unknown }).challenge;
    } catch { return []; }
    const author = presented?.proof?.pr_author;
    const committers = seen?.observation?.committers;
    const bots = seen?.observation?.bots;
    const received = seen?.observation?.created_at;
    if (typeof challenge !== "string" || typeof author !== "string" || typeof received !== "string") return [];
    const check = {
      decision, request, policy: { owners: input.owners, bots: input.bots }, repository: input.repository,
      received_at: received, pr_author: author, challenge, level: "assure",
      committers: Array.isArray(committers) ? committers as string[] : undefined,
      bots: Array.isArray(bots)
        ? [...bots as string[], ...input.bots.flatMap((bot) => bot.forge_accounts ?? [])] : undefined,
    };
    // Any other answer to the same request, such as a stop, holds it back.
    const contested = about.some((item) => item.candidate && item.candidate.kind !== "approve");
    return verifyStoredKeyDecision(check).accepted && decision.kind === "approve" && !contested ? [check] : [];
  });
}

/**
 * The UTC dates on which the replies approving the current vision bytes were created, and whether that ratifies them.
 * The date is the forge's own creation time of each reply, which the approver cannot set.
 */
export function ratification(input: AssureReadinessInput): { ratified: boolean; dates: string[] } {
  const digest = input.vision_digest;
  if (!digest) return { ratified: false, dates: [] };
  const answers = signedAnswers(input, "amend-vision").filter(({ request }) => request.subject.digest === digest);
  return { ratified: visionRatified(answers, digest), dates: [...new Set(answers.map((item) => item.received_at.slice(0, 10)))] };
}

function headApprovals(input: AssureReadinessInput, head: string) {
  return signedAnswers(input, "change-policy").filter(({ request }) =>
    request.target === activationTarget && request.subject.digest === decisionRevision(head));
}

/** Whether the change's head has a signed activation decision made for the target revision it would join. */
export function activationApproved(input: AssureReadinessInput, head: string): boolean {
  const base = input.activation && decisionRevision(input.activation.base);
  return headApprovals(input, head).some(({ request }) => request.policy_revision === base);
}

export async function assureReadiness(input: AssureReadinessInput): Promise<{ ready: boolean; missing: string[] }> {
  const missing: string[] = [];
  const { policy } = input;
  if (!policy.standard || !supportsAssure(policy.standard)) missing.push("a standard that supports assure");
  if (policy.holdout?.mode !== "external") missing.push("holdout.mode external");
  const check = policy.holdout?.check;
  if (!check) missing.push("holdout.check");
  const app = policy.holdout?.app;
  if (app === undefined || app === actionsAppId) missing.push("holdout.app, the App that runs the external check");
  if (!input.owners.some((owner) => owner.keys?.some((key) =>
    !key.revoked && securityKeyTypes.includes(key.public_key.trim().split(/\s+/u)[0] ?? "")))) {
    missing.push("an owner with a registered security key in the protected tenet.yaml");
  }
  if (!ratification(input).ratified) {
    missing.push("two signed amend-vision approvals of the current vision, on different UTC dates");
  }
  if (input.activation && !activationApproved(input, input.activation.head)) {
    missing.push(headApprovals(input, input.activation.head).length
      ? `${activationMissing}; the one given was for an earlier target revision, so approve it again` : activationMissing);
  }
  if (check && app !== undefined && app !== actionsAppId) {
    const problem = await holdoutProblem(input, check, app);
    if (problem) missing.push(problem);
  }
  return { ready: missing.length === 0, missing };
}

export type AssureGateInput = {
  cwd: string;
  repository: string;
  /** The protected target's policy. */
  policy: Policy;
  loadHead(): Promise<Policy>;
  base: string;
  tested: string;
  /** The open or merged pull request, when the change has one. */
  pr?: { number: number; head: string; author?: string | undefined; mergedAt?: string | null | undefined } | undefined;
  evaluation: string;
  records: RecordsStore;
  evidence?: RecordsStore | undefined;
  verifyKey?: ReceiptKey | undefined;
  now: Date;
  captureHoldout?: (binding: HoldoutBinding, appId: number) => Promise<number | null>;
};

export type AssureGate = {
  missing: string[];
  /** A person-present request to show on the pull request. */
  request?: { request: DecisionRequestInput; proof: DecisionProof };
  /** The signed activation covers this change to tenet.yaml: nothing but `level` differs from the target. */
  levelOnly?: true;
};

async function onlyLevelChanges(input: AssureGateInput): Promise<boolean> {
  try {
    const [before, after] = await Promise.all([input.base, input.tested].map(async (ref) => {
      const { level: _level, ...rest } = parse(await git(["show", `${ref}:tenet.yaml`], { cwd: input.cwd })) as
        Record<string, unknown>;
      return jcs(rest);
    }));
    return before === after;
  } catch { return false; }
}

/** What the change's own tenet.yaml asks for, read as text, so that a policy that cannot load is still seen to ask. */
async function asksForAssure(input: AssureGateInput): Promise<boolean> {
  try {
    const raw = parse(await git(["show", `${input.tested}:tenet.yaml`], { cwd: input.cwd })) as
      { level?: unknown; standard?: unknown } | null;
    const standard = typeof raw?.standard === "string" ? raw.standard : input.policy.standard;
    return raw?.level === "assure" && !!standard && supportsAssure(standard);
  } catch { return false; }
}

async function visionDigest(input: AssureGateInput): Promise<string | null> {
  try {
    const file = `${input.policy.paths.records}/vision.md`;
    const bytes = (await catFileBatch(input.tested, [file], { cwd: input.cwd, allowMissing: true })).get(file);
    return bytes ? `sha256:${sha256(bytes)}` : null;
  } catch { return null; }
}

/**
 * The gate at `assure`: null when neither the protected target nor the change asks for it, so nothing changes for
 * other projects. A change that turns it on is checked against its own proposed policy under the target's owners.
 */
export async function assureGate(input: AssureGateInput): Promise<AssureGate | null> {
  const active = input.policy.level === "assure";
  const activating = !active && await asksForAssure(input);
  if (!active && !activating) return null;
  let proposed = input.policy;
  if (activating) {
    try { proposed = await input.loadHead(); }
    catch (error) { return { missing: [error instanceof Error ? error.message : "the proposed policy cannot be read"] }; }
  }
  const { pr, records } = input;
  const snapshots = await Promise.all([records.readDecisions?.(pr?.number ?? 1), records.readFiledDecisions?.(),
    records.readObservations?.()]).catch(() => []);
  const owners = input.policy.owners ?? [];
  const bots = input.policy.bots ?? [];
  const policyDigest = await policyDigestAt(input.cwd, input.base) ?? "";
  const holdout = input.policy.holdout;
  let currentHoldoutCheck: number | null | undefined;
  if (input.captureHoldout) {
    currentHoldoutCheck = null;
    if ((active || input.policy.level === "verify") && policyDigest && holdout?.mode === "external" &&
        holdout.check && holdout.check === proposed.holdout?.check &&
        holdout.app !== undefined && holdout.app === proposed.holdout?.app) {
      currentHoldoutCheck = await input.captureHoldout({
        repository: input.repository, tested_commit: input.tested, policy_digest: policyDigest, check: holdout.check,
      }, holdout.app);
    }
  }
  const facts: AssureReadinessInput = {
    policy: proposed, owners, bots, repository: input.repository, tested_commit: input.tested,
    policy_digest: policyDigest,
    ...(currentHoldoutCheck === undefined ? {} : { currentHoldoutCheck }),
    vision_digest: await visionDigest(input),
    files: Object.assign({}, ...snapshots.map((snapshot) => snapshot?.files)) as Record<string, string>,
    evidence: input.evidence, verifyKey: input.verifyKey,
    ...(activating ? { activation: { head: pr?.head ?? input.tested, base: input.base } } : {}),
  };
  const { missing } = await assureReadiness(facts);
  // `assure` is turned on from a protected `verify` target and from nothing lower: nothing is asked for otherwise.
  if (activating && input.policy.level !== "verify") {
    return { missing: ["a protected target at level verify to turn assure on", ...missing] };
  }
  if (activating && !missing.length) return { missing, ...(await onlyLevelChanges(input) ? { levelOnly: true as const } : {}) };
  // The activation is asked for only when it is the one thing left.
  const last = missing.every((item) => item.startsWith(activationMissing));
  const request = pr?.author && !pr.mergedAt ? nextRequest(input, facts, pr.head, pr.author, last) : undefined;
  return { missing, ...(request ? { request } : {}) };
}

/**
 * The next signed request: the vision approvals first, one for each UTC date of the forge's creation times until
 * there are two, then the activation. A request still waiting for its answer on this evaluation is not asked again.
 */
function nextRequest(input: AssureGateInput, facts: AssureReadinessInput, head: string, author: string,
  last: boolean): AssureGate["request"] {
  const work = `pr-${input.pr!.number}`;
  if (!facts.owners.length) return undefined;
  const answered = new Set(parsed(facts.files, "decisions/").flatMap(([file, value]) =>
    /^decisions\/[a-f0-9]{64}\.json$/u.test(file) ? [value.request_id] : []));
  const waiting = (name: string, digest: string) => parsed(facts.files, "decisions/presentations/").some(([, value]) => {
    const asked = value.work === work && value.evaluation_id === input.evaluation
      ? requestOf(facts.files, value.request_id) : null;
    return !!asked && asked.decision_name === name && asked.subject.digest === digest && !answered.has(asked.request_id) &&
      Date.parse(asked.expires_at ?? "") > input.now.getTime();
  });
  const vision = ratification(facts);
  const revision = decisionRevision(input.base);
  const common = {
    repository: input.repository, work, decision_kind: "approve" as const, evaluation_id: input.evaluation,
    policy_revision: revision, allowed_actors: facts.owners.map(({ id }) => id),
    choices: [{ id: "1", label: "stop" }, { id: "2", label: "approve" }],
    expires_at: new Date(input.now.getTime() + 30 * 86_400_000).toISOString(),
  };
  let request: DecisionRequestInput;
  if (!vision.ratified) {
    const digest = facts.vision_digest;
    if (!digest || vision.dates.includes(input.now.toISOString().slice(0, 10)) || waiting("amend-vision", digest)) {
      return undefined;
    }
    request = { ...common, target: `${input.policy.paths.records}/vision.md`, decision_name: "amend-vision",
      subject: { kind: "vision", digest, base: revision },
      question: `Ratify the vision as it is in this change? Approval ${vision.dates.length + 1} of 2; the two ` +
        "replies must be created on different UTC dates. Sign with your security key: tenet sign <request>." };
  } else if (facts.activation && last && !activationApproved(facts, head)) {
    const digest = decisionRevision(head);
    if (waiting("change-policy", digest)) return undefined;
    request = { ...common, target: activationTarget, decision_name: "change-policy",
      subject: { kind: "commit", digest, base: revision },
      question: "Turn on level assure for this project? Sign with your security key: tenet sign <request>." };
  } else return undefined;
  return { request, proof: {
    owners: facts.owners.map(({ id, forge_accounts, keys }) =>
      ({ id, forge_accounts: [...forge_accounts ?? []], ...(keys ? { keys: [...keys] } : {}) })),
    level: input.policy.level, pr_author: author, minimum_strength: "person-present",
    bots: facts.bots.flatMap((bot) => [...bot.forge_accounts ?? []]),
  } as DecisionProof };
}
