import { jcs, sha256 } from "../core/hash.js";
import { message } from "../core/messages.js";
import type { Decision, Finding, Subject } from "../types/generated.js";

export interface DecisionRequestInput {
  repository: string;
  work: string;
  target: string;
  subject: Subject;
  decision_kind: Decision["kind"];
  decision_name?: "accept-health-regression" | "approve-definition" | "change-policy";
  /** `approve-definition` only: the bytes the answer approves. */
  definition_digest?: string;
  criteria_digest?: string;
  question: string;
  choices: readonly { id: string; label: string }[];
  evaluation_id: string;
  policy_revision: string;
  allowed_actors: readonly string[];
  /** Absent on `approve-definition`: it lasts until the definition or criteria change. */
  expires_at?: string;
}

export interface DecisionRequest extends DecisionRequestInput {
  request_id: string;
}

export function decisionRevision(value: string): string {
  const sha1 = /^(?:sha1[:-])?([a-f0-9]{40})$/i.exec(value);
  if (sha1?.[1]) return `sha1:${sha1[1].toLowerCase()}`;
  const sha256 = /^(?:sha256[:-])?([a-f0-9]{64})$/i.exec(value);
  if (sha256?.[1]) return `sha256:${sha256[1].toLowerCase()}`;
  throw new Error("invalid Git revision for decision");
}

/** GitHub logins differ only in case when they are the same account. */
export function sameLogin(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

export function makeRequest(input: DecisionRequestInput): DecisionRequest {
  const { kind, digest, base } = input.subject;
  const request = {
    repository: input.repository,
    work: input.work,
    target: input.target,
    subject: { kind, digest, ...(base === undefined ? {} : { base }) },
    decision_kind: input.decision_kind,
    ...(input.decision_name ? { decision_name: input.decision_name } : {}),
    ...(input.definition_digest ? { definition_digest: input.definition_digest } : {}),
    ...(input.criteria_digest ? { criteria_digest: input.criteria_digest } : {}),
    question: input.question,
    choices: input.choices.map(({ id, label }) => ({ id, label })),
    evaluation_id: input.evaluation_id,
    policy_revision: input.policy_revision,
    allowed_actors: [...input.allowed_actors].sort(),
    ...(input.expires_at === undefined ? {} : { expires_at: input.expires_at }),
  };
  const key = jcs({ domain: "tenet.decision.request.v1", ...request });
  return { ...request, request_id: `sha256:${sha256(key)}` };
}

export function renderRequest(request: DecisionRequest): string {
  const evaluation = request.evaluation_id;
  return [
    `### Tenet decision · ${request.work} · ${request.decision_kind}`,
    "",
    request.question,
    ...request.choices.map(({ id, label }) => `- ${id}. ${label}`),
    "",
    request.decision_name === "approve-definition"
      ? [`Definition \`${request.definition_digest}\``, `Criteria \`${request.criteria_digest}\``, "",
        `Approve this pull request, or reply \`/tenet approve @${evaluation}\`.`,
        `To stop or revise, reply \`/tenet pick <n> @${evaluation}\`.`].join("\n")
      : request.decision_name === "accept-health-regression"
      ? `Reply \`/tenet waive ${request.target} @${evaluation} <reason>\` (expires ${request.expires_at}).`
      : request.decision_name === "change-policy"
      ? `To approve, approve this pull request or reply \`/tenet approve @${evaluation}\`. ` +
        `To stop, reply \`/tenet pick 1 @${evaluation}\`.`
      : `Reply \`/tenet approve @${evaluation}\` or \`/tenet pick <n> @${evaluation}\` (expires ${request.expires_at}).`,
    "",
  ].join("\n").replace(/\r\n?/gu, "\n");
}

export interface ForgeAnswerSource {
  kind: "pull_request_review" | "issue_comment";
  repository: string;
  source_id: string;
  content_digest: string;
}

export function answerRecorderKey(request: DecisionRequest, source: ForgeAnswerSource): string {
  return sha256(jcs({
    repository: source.repository,
    source_kind: source.kind,
    source_id: source.source_id,
    request_id: request.request_id,
    evaluation_id: request.evaluation_id,
    content_digest: source.content_digest,
  }));
}

export function keyWasRevoked(signedAt: string, revokedAt: string | undefined): boolean {
  return revokedAt !== undefined && Date.parse(signedAt) >= Date.parse(revokedAt);
}

export type DecisionReply =
  | { kind: "approve"; evaluation_id?: string }
  | { kind: "pick"; choice_id: string; evaluation_id?: string }
  | { kind: "bless"; doc: string; section: string; evaluation_id?: string }
  | { kind: "waive"; indicator: string; evaluation_id: string; reason: string }
  | { kind: "not-useful"; finding_id: string; reason: string };

export function parseDecisionReply(body: string): DecisionReply | null {
  const line = body.trim();
  if (/[\r\n]/u.test(line)) return null;
  const notUseful = /^\/tenet[ \t]+not-useful[ \t]+(\S+)[ \t]+(.+)$/u.exec(line);
  if (notUseful?.[1] && notUseful[2]) {
    return { kind: "not-useful", finding_id: notUseful[1], reason: notUseful[2] };
  }
  const waiver = /^\/tenet[ \t]+waive[ \t]+(\S+)[ \t]+@(\S+)[ \t]+(.+)$/u.exec(line);
  if (waiver?.[1] && waiver[2] && waiver[3]) {
    return { kind: "waive", indicator: waiver[1], evaluation_id: waiver[2], reason: waiver[3] };
  }
  const reply = /^\/tenet[ \t]+(approve|pick[ \t]+([1-9][0-9]*)|bless[ \t]+([^\s#]+)#([^\s#]+))(?:[ \t]+@(\S+))?$/u.exec(line);
  if (!reply) return null;
  const evaluation = reply[5] ? { evaluation_id: reply[5] } : {};
  if (reply[2]) return { kind: "pick", choice_id: reply[2], ...evaluation };
  if (reply[3] && reply[4]) return { kind: "bless", doc: reply[3], section: reply[4], ...evaluation };
  return { kind: "approve", ...evaluation };
}

export type DecisionAnswerEvent = ForgeAnswerSource & {
  created_at: string;
  observed_at?: string;
  edited?: boolean;
  actor_login: string;
} & ({ kind: "issue_comment"; body: string; reason?: string } |
  { kind: "pull_request_review"; state: string; reviewed_commit: string });

export type DecisionProof = {
  owners: ReadonlyArray<{ id: string; forge_accounts: readonly string[] }>;
  level: "observe" | "protect" | "verify" | "assure";
  pr_author: string;
  minimum_strength: "forge-verified" | "person-present";
  blessing?: { doc: string; section: string; blessed_digest: string; commit_author: string };
  waiver?: { scope: unknown; expiry: string; reason?: string };
  finding_ids?: readonly string[];
  agent_session_owner?: string;
  credential_separation_attested?: boolean;
  resolve_source_ids?: readonly string[];
};

export type DecisionPresentation = {
  request_id: string;
  repository: string;
  work: string;
  evaluation_id: string;
  commit: string;
  presented_at: string;
  visible_source_id: string;
  proof: DecisionProof;
};

export type DecisionSnapshot = {
  current_evaluation_id: string;
  current_tested_commit: string;
  presentation: DecisionPresentation | null;
  eligible_count: number;
};

export type DecisionObservation = {
  forge_source_id: string;
  created_at: string;
  content_digest: string;
  observed_at?: string;
  reviewed_commit?: string;
  reviewed_revision?: string;
  state?: string;
  stale?: true;
  expired?: true;
  rejected?: true;
  kind?: "not-useful";
  finding_id?: string;
  reason?: string;
  actor?: string;
  evaluation_id?: string;
  recorded_at?: string;
  agent_session?: "detected" | "unavailable";
  revoked?: true;
};

export type DecisionAnswer = {
  decision: Decision | null;
  observation: DecisionObservation;
  findings: Finding[];
  prompt_fresh_decision?: true;
};

type DecisionFindingCode =
  | "TN-DEC-ACTOR" | "TN-DEC-AMBIGUOUS" | "TN-DEC-CONFLICT" | "TN-DEC-EXPIRED"
  | "TN-DEC-KEY-REVOKED" | "TN-DEC-SELF-VERIFY" | "TN-DEC-STALE";

function decisionFinding(code: DecisionFindingCode, vars: Record<string, string | number>): Finding {
  return {
    code, severity: code === "TN-DEC-AMBIGUOUS" || code === "TN-DEC-EXPIRED" || code === "TN-DEC-STALE"
      ? "warning" : "error",
    rule: null, file: null, line: null, ...message(code, vars),
  };
}

function reviewSourceRevoked(
  observations: readonly Pick<DecisionObservation, "forge_source_id" | "created_at" | "observed_at" | "revoked" | "state">[],
  source: string,
): boolean {
  let latest: { time: number; revoked: boolean } | undefined;
  for (const observation of observations) {
    if (observation.forge_source_id !== source) continue;
    const time = Date.parse(observation.observed_at ?? observation.created_at);
    if (!Number.isFinite(time)) continue;
    const state = observation.state?.toLowerCase();
    const revoked = observation.revoked === true || state !== undefined &&
      (state !== "approved" || observation.observed_at !== undefined);
    if (!latest || time > latest.time || time === latest.time && revoked) latest = { time, revoked };
  }
  return latest?.revoked ?? false;
}

function reviewObservation(value: unknown): DecisionObservation | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.forge_source_id !== "string" || typeof record.created_at !== "string" ||
      typeof record.content_digest !== "string") return undefined;
  return { forge_source_id: record.forge_source_id, created_at: record.created_at, content_digest: record.content_digest,
    ...(typeof record.observed_at === "string" ? { observed_at: record.observed_at } : {}),
    ...(typeof record.state === "string" ? { state: record.state } : {}),
    ...(record.revoked === true ? { revoked: true } : {}) };
}

/** The same review source can have several immutable deliveries. A filed decision inherits that source's latest state. */
export function decisionRecordFilter(entries: Iterable<readonly [string, unknown]>, repository?: string) {
  const sources = new Map<string, DecisionObservation[]>();
  const keys = new Map<string, string>();
  const keyOf = (name: string) => /(?:^|\/)([a-f0-9]{64})(?:\.json)?$/.exec(name)?.[1];
  const dataOf = (value: unknown): Record<string, unknown> | undefined => {
    if (typeof value === "string") {
      try { value = JSON.parse(value); } catch { return undefined; }
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    if (record.kind !== "decision-observation") return record.source_kind === "pull_request_review" ? record : undefined;
    const data = record.data;
    return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : undefined;
  };
  const add = (name: string, value: unknown) => {
    const data = dataOf(value);
    if (data?.source_kind !== "pull_request_review" || repository && typeof data.repository === "string" &&
        data.repository.toLowerCase() !== repository.toLowerCase()) return undefined;
    const observation = reviewObservation(data.observation);
    if (!observation) return undefined;
    const repo = typeof data.repository === "string" ? data.repository.toLowerCase() : repository?.toLowerCase() ?? "";
    const source = `${repo}\0${observation.forge_source_id}`;
    const list = sources.get(source) ?? [];
    if (!list.some((item) => item.content_digest === observation.content_digest && item.created_at === observation.created_at &&
        item.observed_at === observation.observed_at && item.state === observation.state && item.revoked === observation.revoked)) list.push(observation);
    sources.set(source, list);
    const key = keyOf(name);
    if (key) keys.set(key, source);
    return source;
  };
  for (const [name, value] of entries) add(name, value);
  const sourceFor = (name: string, value?: unknown) => {
    const current = value === undefined ? undefined : add(name, value);
    const key = keyOf(name);
    return current ?? (key ? keys.get(key) : undefined);
  };
  const active = (name: string, value?: unknown): boolean => {
    const source = sourceFor(name, value);
    return !source || !reviewSourceRevoked(sources.get(source) ?? [], source.slice(source.indexOf("\0") + 1));
  };
  return Object.assign(active, {
    known: (name: string, value?: unknown): boolean => {
      const source = sourceFor(name, value);
      return !!source && (sources.get(source) ?? []).some((item) => !!item.state || item.revoked === true);
    },
  });
}

export function recordAnswer(request: DecisionRequest, event: DecisionAnswerEvent, snapshot: DecisionSnapshot): DecisionAnswer {
  const review = event.kind === "pull_request_review" ? event : null;
  const revoked = review && (event.edited === true || review.state.toLowerCase() !== "approved");
  const observation: DecisionObservation = {
    forge_source_id: event.source_id, created_at: event.created_at, content_digest: event.content_digest,
    ...(event.observed_at ? { observed_at: event.observed_at } : {}),
    ...(review ? { reviewed_commit: review.reviewed_commit, state: review.state } : {}),
    ...(revoked ? { revoked: true } : {}),
  };
  const result: DecisionAnswer = { decision: null, observation, findings: [] };
  const presentation = snapshot.presentation;
  if (event.edited || (review && review.state.toLowerCase() !== "approved") || !presentation) return result;
  const time = Date.parse(event.created_at);
  const presented = Date.parse(presentation.presented_at);
  const expires = request.expires_at === undefined ? Number.POSITIVE_INFINITY : Date.parse(request.expires_at);
  if (![time, presented].every(Number.isFinite) || Number.isNaN(expires) || time < presented ||
      presentation.repository !== event.repository || request.repository !== event.repository ||
      presentation.request_id !== request.request_id || presentation.work !== request.work ||
      presentation.evaluation_id !== request.evaluation_id) return result;
  const reply = review ? { kind: "approve" as const } : parseDecisionReply(event.kind === "issue_comment" ? event.body : "");
  if (!reply) return result;
  if (reply.kind === "waive" && (request.decision_name !== "accept-health-regression" || reply.indicator !== request.target)) return result;
  if (request.decision_name === "accept-health-regression" && reply.kind !== "waive" && reply.kind !== "not-useful") return result;
  const requestedEval = "evaluation_id" in reply ? reply.evaluation_id : undefined;
  const proof = presentation.proof;
  const owner = proof.owners.filter((candidate) => request.allowed_actors.includes(candidate.id) &&
    candidate.forge_accounts.some((account) => sameLogin(account, event.actor_login)));
  const [authorized] = owner;
  if (!authorized || owner.length !== 1) {
    observation.rejected = true;
    result.findings.push(decisionFinding("TN-DEC-ACTOR", { actor: event.actor_login }));
    return result;
  }
  const actor = authorized.id;
  // A change-policy request is bound to the head it was asked on; a later evaluation of the same head leaves it.
  if (request.decision_name !== "change-policy" && request.evaluation_id !== snapshot.current_evaluation_id ||
      (requestedEval !== undefined && requestedEval !== request.evaluation_id) ||
      presentation.commit !== snapshot.current_tested_commit ||
      (review && review.reviewed_commit !== presentation.commit)) {
    observation.stale = true;
    if (review) observation.reviewed_revision = review.reviewed_commit;
    result.findings.push(decisionFinding("TN-DEC-STALE", {
      actual: requestedEval ?? (review && review.reviewed_commit !== presentation.commit
        ? review.reviewed_commit : request.evaluation_id),
      expected: review && review.reviewed_commit !== presentation.commit
        ? presentation.commit : snapshot.current_evaluation_id,
    }));
    return result;
  }
  if (time >= expires) {
    observation.expired = true;
    result.prompt_fresh_decision = true;
    result.findings.push(decisionFinding("TN-DEC-EXPIRED", { id: request.request_id, expires_at: request.expires_at! }));
    return result;
  }
  if (snapshot.eligible_count !== 1 || (!review && !requestedEval &&
      proof.level === "assure" && (reply.kind === "approve" || reply.kind === "pick" || reply.kind === "bless"))) {
    result.prompt_fresh_decision = true;
    result.findings.push(decisionFinding("TN-DEC-AMBIGUOUS", { count: snapshot.eligible_count }));
    return result;
  }
  if (reply.kind === "not-useful") {
    if (proof.finding_ids?.includes(reply.finding_id)) {
      Object.assign(observation, {
        kind: reply.kind, finding_id: reply.finding_id, reason: reply.reason,
        actor, evaluation_id: request.evaluation_id, recorded_at: event.created_at,
      });
    }
    return result;
  }
  if (proof.minimum_strength !== "forge-verified") return result;
  const self = sameLogin(proof.pr_author, event.actor_login);
  const high = proof.level === "verify" || proof.level === "assure";
  // Option 3 of approve-definition is the same approval as `/tenet approve`.
  const approving = reply.kind === "approve" || reply.kind === "bless" ||
    request.decision_name === "approve-definition" && reply.kind === "pick" && reply.choice_id === "3";
  if (self && high && approving) {
    result.findings.push(decisionFinding("TN-DEC-SELF-VERIFY", { actor, level: proof.level }));
    return result;
  }
  if (proof.agent_session_owner === actor && proof.credential_separation_attested !== true) {
    observation.agent_session = "detected";
  }
  const base: Omit<Decision, "kind"> = {
    actor, target: request.target, subject: request.subject, request_id: request.request_id, evaluation_id: request.evaluation_id,
    proof: { strength: "forge-verified", via: review ? "review" : "reply", policy_revision: request.policy_revision },
  };
  if (request.decision_name === "approve-definition") {
    const choice = reply.kind === "approve" ? "3" : reply.kind === "pick" ? reply.choice_id : undefined;
    if (!request.choices.some(({ id }) => id === choice)) return result;
    result.decision = {
      ...base, ...(choice === "3" ? { kind: "approve" as const } : { kind: "choose" as const, choice_id: choice! }),
      name: request.decision_name, "x-criteria-digest": request.criteria_digest, "x-opened-by": proof.pr_author,
      // Nothing attests that the agent cannot use this account, so the answer is detected, not independent (ci.md 6).
      ...(proof.credential_separation_attested === true ? {} : { "x-assurance": "detected" }),
    } as unknown as Decision;
  } else if (request.decision_name === "change-policy") {
    // The name and the account are kept: a later reader checks both against the policy.
    if (reply.kind !== "approve" && !(reply.kind === "pick" && request.choices.some(({ id }) => id === reply.choice_id))) {
      return result;
    }
    result.decision = { ...base, name: request.decision_name,
      ...(reply.kind === "approve" ? { kind: "approve" as const } : { kind: "choose" as const, choice_id: reply.choice_id }) };
    Object.assign(observation, { forge_actor: event.actor_login });
  } else if (reply.kind === "pick") {
    if ((request.decision_kind !== "choose" && request.decision_kind !== "approve") ||
        !request.choices.some(({ id }) => id === reply.choice_id)) return result;
    result.decision = { ...base, kind: "choose", choice_id: reply.choice_id };
  } else if (reply.kind === "bless") {
    const pinned = proof.blessing;
    const target = reply.doc + "#" + reply.section;
    if (request.decision_kind !== "approve" || request.target !== target ||
        pinned?.doc !== reply.doc || pinned.section !== reply.section) return result;
    result.decision = { ...base, kind: "approve", name: "bless-section", recorded: "forge",
      data: { ...pinned, signer: actor } };
  } else if (request.decision_kind === "waive") {
    const waiver = proof.waiver;
    const reason = (reply.kind === "waive" ? reply.reason : event.kind === "issue_comment" ? event.reason : undefined) ?? waiver?.reason;
    if (!reason?.trim() || !waiver || waiver.scope === undefined || waiver.scope === null ||
        !(Date.parse(waiver.expiry) > time) || (self && high)) return result;
    result.decision = { ...base, kind: "waive", scope: waiver.scope, expiry: waiver.expiry, reason,
      ...(request.decision_name ? { name: request.decision_name } : {}) };
    if (request.decision_name === "accept-health-regression") Object.assign(observation, { forge_actor: event.actor_login });
  } else if (request.decision_kind === "approve") {
    result.decision = { ...base, kind: "approve" };
  }
  if (result.decision?.kind === "approve" && self) result.decision.proof.self_accepted = true;
  return result;
}

export function decisionConsensus(request: DecisionRequest, candidates: readonly Decision[],
  resolutions: readonly Decision[] = []): {
  decision: Decision | null; findings: Finding[];
} {
  const valid = candidates.filter((candidate) => candidate.request_id === request.request_id &&
    candidate.evaluation_id === request.evaluation_id);
  const authorized = resolutions.filter((candidate) => valid.includes(candidate));
  const choices = authorized.length ? authorized : valid;
  const variants = new Map(choices.map((candidate) => [
    jcs({ kind: candidate.kind, choice_id: candidate.choice_id ?? null, target: candidate.target,
      scope: candidate.scope ?? null, expiry: candidate.expiry ?? null, data: candidate.data ?? null }),
    candidate,
  ]));
  if (variants.size > 1) {
    return { decision: null, findings: [decisionFinding("TN-DEC-CONFLICT", {
      id: request.request_id, choices: [...new Set(choices.map((choice) => choice.choice_id ?? choice.kind))].sort().join(", "),
    })] };
  }
  return { decision: choices[0] ?? null, findings: [] };
}
