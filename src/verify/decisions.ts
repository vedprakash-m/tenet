import { jcs, sha256 } from "../core/hash.js";
import type { Decision, Subject } from "../types/generated.js";

export interface DecisionRequestInput {
  repository: string;
  work: string;
  target: string;
  subject: Subject;
  decision_kind: Decision["kind"];
  question: string;
  choices: readonly { id: string; label: string }[];
  evaluation_id: string;
  policy_revision: string;
  allowed_actors: readonly string[];
  expires_at: string;
}

export interface DecisionRequest extends DecisionRequestInput {
  request_id: string;
}

export function makeRequest(input: DecisionRequestInput): DecisionRequest {
  const { kind, digest, base } = input.subject;
  const request = {
    repository: input.repository,
    work: input.work,
    target: input.target,
    subject: { kind, digest, ...(base === undefined ? {} : { base }) },
    decision_kind: input.decision_kind,
    question: input.question,
    choices: input.choices.map(({ id, label }) => ({ id, label })),
    evaluation_id: input.evaluation_id,
    policy_revision: input.policy_revision,
    allowed_actors: [...input.allowed_actors].sort(),
    expires_at: input.expires_at,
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
    `Reply \`/tenet approve @${evaluation}\` or \`/tenet pick <n> @${evaluation}\` (expires ${request.expires_at}).`,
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
  | { kind: "not-useful"; finding_id: string; reason: string };

export function parseDecisionReply(body: string): DecisionReply | null {
  const line = body.trim();
  if (/[\r\n]/u.test(line)) return null;
  const notUseful = /^\/tenet[ \t]+not-useful[ \t]+(\S+)[ \t]+(.+)$/u.exec(line);
  if (notUseful?.[1] && notUseful[2]) {
    return { kind: "not-useful", finding_id: notUseful[1], reason: notUseful[2] };
  }
  const reply = /^\/tenet[ \t]+(approve|pick[ \t]+([1-9][0-9]*)|bless[ \t]+([^\s#]+)#([^\s#]+))(?:[ \t]+@(\S+))?$/u.exec(line);
  if (!reply) return null;
  const evaluation = reply[5] ? { evaluation_id: reply[5] } : {};
  if (reply[2]) return { kind: "pick", choice_id: reply[2], ...evaluation };
  if (reply[3] && reply[4]) return { kind: "bless", doc: reply[3], section: reply[4], ...evaluation };
  return { kind: "approve", ...evaluation };
}
