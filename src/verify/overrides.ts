import { jcs, sha256 } from "../core/hash.js";
import { signReceipt, verifyReceipt, type ReceiptKey, type SignedReceipt } from "../core/sign.js";
import type { Policy } from "../policy/index.js";
import type { Decision, ProofCard } from "../types/generated.js";
import { makeRequest, type DecisionAnswerEvent, type DecisionPresentation, type DecisionProof, type DecisionRequest } from "./decisions.js";
import { evidenceFilePath, evidenceRef, keepEvidence } from "./evidence.js";
import type { PullRequest } from "./forge.js";
import { reportRecorderStorageError, type RecordsStore, type RunLocator } from "./records.js";

const control = "ci-results";
const unavailable = [
  /^waiting for tests$/,
  /^not checked: [0-9]+ of [0-9]+ bundles unavailable$/,
  /^not checked: check timed out$/,
  /^not checked: bundle refused \(TN-RECORD-BUNDLE\)$/,
];

function ciResultsUnavailable(card: ProofCard) {
  return card.degraded.some((reason) => unavailable.some((pattern) => pattern.test(reason)));
}

function overrideScope(
  repository: string, pr: number, tested_revision: string, evaluation_id: string, policy_revision: string,
  { id, attempt }: Pick<RunLocator, "id" | "attempt">,
) {
  return { control, repository, pr, tested_revision, evaluation_id, policy_revision, run_id: id, run_attempt: attempt };
}

export type CiOverrideRequest = { request: DecisionRequest; proof: DecisionProof };

export async function planCiOverride({ card, repository, pr, policy, now, records, run }: {
  card: ProofCard;
  repository: string;
  pr: PullRequest;
  policy: Policy;
  now: Date;
  records: RecordsStore;
  run: Pick<RunLocator, "id" | "attempt">;
}): Promise<CiOverrideRequest | null> {
  if (!ciResultsUnavailable(card) || !pr.author || !records.readDecisions ||
      (policy.level !== "verify" && policy.level !== "assure") ||
      card.tested.head !== pr.head || card.tested.base !== pr.base) return null;
  const owners = (policy.owners ?? []).flatMap(({ id, forge_accounts }) => {
    const accounts = forge_accounts?.filter((login) => login !== pr.author) ?? [];
    return accounts.length ? [{ id, forge_accounts: accounts }] : [];
  });
  if (!owners.length) return null;
  const previous = await records.readDecisions(pr.number);
  const target = overrideScope(repository, pr.number, card.tested.commit, card.evaluation_id, card.tested.base, run);
  const presentations = Object.entries(previous.files).flatMap(([file, bytes]) =>
    file.startsWith("decisions/presentations/") ? [JSON.parse(bytes) as DecisionPresentation] : []);
  for (const shown of presentations) {
    if (shown.repository !== repository || shown.work !== `pr-${pr.number}` || shown.commit !== pr.head ||
        shown.evaluation_id !== target.evaluation_id || !/^check-run:\d+$/.test(shown.visible_source_id)) continue;
    const bytes = previous.files[`decisions/requests/${shown.request_id}.json`];
    if (!bytes) continue;
    const request = JSON.parse(bytes) as DecisionRequest;
    if (request.decision_name === "override" && request.repository === target.repository &&
      request.work === `pr-${target.pr}` && request.target === target.control &&
      request.evaluation_id === target.evaluation_id && request.subject?.digest === target.tested_revision &&
      request.policy_revision === target.policy_revision && Date.parse(request.expires_at) > now.getTime()) {
      return { request, proof: shown.proof };
    }
  }
  const expiry = new Date(now.getTime() + 30 * 86_400_000).toISOString();
  return {
    request: makeRequest({
      repository, work: `pr-${pr.number}`, target: control,
      subject: { kind: "change", digest: target.tested_revision, base: target.policy_revision },
      decision_kind: "waive", decision_name: "override",
      question: "Record a waiver for this evaluation's unavailable CI results?",
      choices: [], evaluation_id: target.evaluation_id, policy_revision: target.policy_revision,
      allowed_actors: owners.map(({ id }) => id), expires_at: expiry,
    }),
    proof: { owners, level: policy.level, pr_author: pr.author, minimum_strength: "forge-verified", waiver: { scope: target, expiry } },
  };
}

export async function keepCiOverride({ decision, event, pr, latest, evidence, key, wait }: {
  decision: Decision;
  event: DecisionAnswerEvent;
  pr: PullRequest;
  latest: RunLocator;
  evidence: RecordsStore;
  key?: ReceiptKey;
  wait?: () => Promise<unknown>;
}): Promise<string | null> {
  if (!key || decision.kind !== "waive" || decision.name !== "override" || decision.target !== control ||
      event.kind !== "issue_comment" || event.edited || decision.proof.strength !== "forge-verified" ||
      decision.proof.via !== "reply" || !decision.expiry || !(Date.parse(event.created_at) < Date.parse(decision.expiry)) ||
      !decision.evaluation_id || !decision.request_id || decision.subject.kind !== "change" ||
      decision.evaluation_id !== latest.evaluation_id || decision.subject.base !== pr.base ||
      decision.proof.policy_revision !== pr.base || event.actor_login === pr.author) return null;
  const proposed = decision.scope as Partial<ReturnType<typeof overrideScope>> | undefined;
  const id = proposed?.run_id;
  const attempt = proposed?.run_attempt;
  if (typeof id !== "string" || !/^[A-Za-z0-9-]+$/.test(id) ||
      typeof attempt !== "number" || !Number.isSafeInteger(attempt) || attempt < 1) return null;
  const scope = overrideScope(event.repository, pr.number, decision.subject.digest, decision.evaluation_id, pr.base, { id, attempt });
  if (jcs(proposed) !== jcs(scope)) return null;
  const subject = { repository: scope.repository, commit: scope.tested_revision, target: scope.policy_revision };
  const digest = `sha256:${sha256(jcs(subject))}`;
  const original = `${digest}/${scope.evaluation_id}-${id}-${attempt}.json`;
  try {
    const { files } = await evidence.read([original]);
    const bytes = files[original];
    if (!bytes) return null;
    const { receipt, envelope } = JSON.parse(bytes) as SignedReceipt<{
      conclusion: string; evaluation_id: string; repository: string; work: string; card: ProofCard;
    }>;
    if (receipt.conclusion !== "failure" || receipt.evaluation_id !== scope.evaluation_id ||
        receipt.repository !== scope.repository || receipt.work !== `pr-${pr.number}` ||
        receipt.card.tested.head !== pr.head || receipt.card.tested.base !== pr.base ||
        receipt.card.tested.commit !== scope.tested_revision || !ciResultsUnavailable(receipt.card) ||
        evidenceFilePath(envelope.store_path) !== original || !verifyReceipt({ receipt, envelope, key }).valid) return null;
    const signed = signReceipt({
      schema_version: 1,
      kind: "ci-override",
      id: `override-${sha256(jcs({ request: decision.request_id, source: event.source_id }))}`,
      subject,
      subject_digest: digest,
      ...scope,
      disposition: "accepted-without-verification",
      conclusion: "failure",
      verified_credit: false,
      actor: decision.actor,
      forge_actor: event.actor_login,
      source_id: event.source_id,
      source_digest: event.content_digest,
      request_id: decision.request_id,
      reason: decision.reason,
      expiry: decision.expiry,
      original_receipt: envelope.store_path,
    }, key);
    return await keepEvidence(evidence, signed, wait) ? signed.envelope.store_path : null;
  } catch (error) {
    reportRecorderStorageError(evidenceRef, "override receipt unavailable", error);
    return null;
  }
}
