import { jcs, sha256 } from "../core/hash.js";
import { validate } from "../core/schema.js";
import type { Policy } from "../policy/index.js";
import type { Decision, Finding } from "../types/generated.js";
import { canDelegate, delegatedActors, type DelegationRecord } from "./delegation.js";
import { decisionRecordFilter, decisionRevision, sameLogin, validDelegationExpiry, type DecisionAnswer, type DecisionAnswerEvent, type DecisionReply, type DecisionRequest } from "./decisions.js";
import type { RecordsSnapshot, RecordsStore } from "./records.js";

export type DelegationContext = {
  policy: Pick<Policy, "owners" | "bots">;
  pr: { number: number; head: string; base: string; author?: string };
  committers?: readonly string[] | (() => Promise<readonly string[]>);
  /** `policyDigestAt` of the target commit, read by the recorder. Without it a grant counts nothing. */
  policyDigest?: string | undefined;
};

type Grant = { kind: "delegation-grant"; id: string; issued_at: string; decision: Decision; giver_accounts: readonly string[]; receiver_accounts?: readonly string[]; policy_digest?: string };
type Revoke = { kind: "delegation-revoke"; id: string; at: string; actor: string; decision: Decision };
type Entry = (Grant | Revoke) & { schema_version: 1; repository: string; pr: number; source_id: string; content_digest: string };

export const delegationPrefix = "decisions/delegations/";
const filename = (key: string) => delegationPrefix + key + ".json";
const eventKey = (event: DecisionAnswerEvent) => sha256(jcs({
  repository: event.repository, source_kind: event.kind, source_id: event.source_id, content_digest: event.content_digest,
}));

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function entries(snapshot: RecordsSnapshot, repository: string): Array<[string, Entry]> {
  return entriesFrom(Object.entries(snapshot.files), repository);
}

function entriesFrom(files: Iterable<readonly [string, unknown]>, repository: string): Array<[string, Entry]> {
  const values = [...files];
  const active = decisionRecordFilter(values, repository);
  return values.flatMap(([name, text]) => {
    if (!name.startsWith(delegationPrefix) || !/^decisions\/delegations\/[a-f0-9]{64}\.json$/.test(name)) return [];
    try {
      const value = object(typeof text === "string" ? JSON.parse(text) : text);
      if (!value || value.schema_version !== 1 || typeof value.repository !== "string" ||
          value.repository.toLowerCase() !== repository.toLowerCase() ||
          (value.kind !== "delegation-grant" && value.kind !== "delegation-revoke") ||
          typeof value.id !== "string" || typeof value.source_id !== "string" || typeof value.content_digest !== "string" ||
          !validate("decision", value.decision).ok || !active(name, value)) return [];
      const decision = value.decision as Decision;
      if (value.kind === "delegation-grant" && (decision.kind !== "delegate" ||
          decision.name !== undefined && decision.name !== "delegate" || typeof value.issued_at !== "string")) return [];
      if (value.kind === "delegation-revoke" && (decision.kind !== "resolve" || decision.name !== "revoke-delegation" ||
          typeof value.at !== "string" || typeof value.actor !== "string")) return [];
      return [[name, value as unknown as Entry]];
    } catch { return []; }
  });
}

function owner(context: DelegationContext, login: string) {
  const owners = (context.policy.owners ?? []).filter((item) => item.forge_accounts?.some((account) => sameLogin(account, login)));
  return owners.length === 1 ? owners[0] : undefined;
}

function isBot(context: DelegationContext, accounts: readonly string[]): boolean {
  return (context.policy.bots ?? []).some((bot) => bot.forge_accounts?.some((account) =>
    accounts.some((item) => sameLogin(account, item))));
}

function observation(event: DecisionAnswerEvent) {
  return { forge_source_id: event.source_id, content_digest: event.content_digest, created_at: event.created_at,
    ...(event.observed_at ? { observed_at: event.observed_at } : {}) };
}

function refusal(event: DecisionAnswerEvent, reason: string): DecisionAnswer {
  return { decision: null, observation: { ...observation(event), rejected: true }, findings: [{
    code: "TN-DEC-ACTOR", severity: "error", rule: null, file: null, line: null,
    message: `Delegation refused: ${reason}.`, fix: "Use a trusted owner and a valid, unexpired delegation.",
  } satisfies Finding] };
}

function decision(context: DelegationContext, actor: string, target: string, kind: "delegate" | "resolve",
  fields: Partial<Decision> = {}): Decision {
  return { kind, actor, target, subject: { kind: "change", digest: decisionRevision(context.pr.head),
    base: decisionRevision(context.pr.base) }, proof: { strength: "forge-verified", via: "reply",
    policy_revision: decisionRevision(context.pr.base) }, ...fields };
}

export async function persistDelegationReply(
  store: Pick<RecordsStore, "write" | "readDelegations">, event: DecisionAnswerEvent, reply: Extract<DecisionReply, { kind: "delegate" | "revoke" }>,
  context: DelegationContext | undefined, wait: () => Promise<unknown>,
): Promise<{ kept: boolean; result: DecisionAnswer; filename: string }> {
  const key = eventKey(event), path = filename(key);
  if (!context || event.kind !== "issue_comment" || event.edited || !store.readDelegations) {
    return { kept: false, filename: path, result: refusal(event, "the forge reply or trusted policy is unavailable") };
  }
  const giver = owner(context, event.actor_login);
  if (!giver || isBot(context, giver.forge_accounts ?? [])) {
    return { kept: false, filename: path, result: refusal(event, "the actor is not a trusted owner") };
  }
  let result: DecisionAnswer = { decision: null, observation: observation(event), findings: [] };
  for (let retry = 0; retry <= 8; retry += 1) {
    const snapshot = await store.readDelegations().catch(() => undefined);
    if (!snapshot) return { kept: false, filename: path, result: refusal(event, "the delegation store could not be read") };
    const all = entries(snapshot, event.repository);
    const prior = all.find(([name]) => name === path)?.[1];
    if (prior) return { kept: true, filename: path, result: { decision: prior.decision, observation: observation(event), findings: [] } };
    if (reply.kind === "delegate") {
      const receivers = (context.policy.owners ?? []).filter((item) => item.id === reply.owner);
      const receiver = receivers.length === 1 ? receivers[0] : undefined;
      if (!receiver || receiver.id === giver.id || !receiver.forge_accounts?.length || isBot(context, receiver.forge_accounts) ||
          receiver.forge_accounts.some((account) => giver.forge_accounts?.some((own) => sameLogin(account, own))) ||
          !canDelegate(reply.decision) || !validDelegationExpiry(reply.expiry) ||
          Date.parse(reply.expiry) <= Date.parse(event.created_at)) {
        return { kept: false, filename: path, result: refusal(event, "the receiver, decision or expiry is invalid") };
      }
      const id = "sha256:" + key;
      const granted = decision(context, giver.id, reply.decision, "delegate", { id, name: "delegate",
        scope: { to: receiver.id, work: reply.work === "*" ? "*" : [reply.work] }, expiry: reply.expiry });
      const entry: Entry = { schema_version: 1, kind: "delegation-grant", repository: event.repository, pr: context.pr.number,
        source_id: event.source_id, content_digest: event.content_digest, id, issued_at: event.created_at,
        giver_accounts: giver.forge_accounts ?? [], receiver_accounts: receiver.forge_accounts ?? [], decision: granted,
        ...(context.policyDigest ? { policy_digest: context.policyDigest } : {}) };
      result = { decision: granted, observation: observation(event), findings: [] };
      if (await store.write(snapshot, { [path]: jcs(entry) + "\n" }, "tenet: delegation grant")) return { kept: true, filename: path, result };
    } else {
      const found = all.find(([, value]) => value.kind === "delegation-grant" &&
        (value.id === reply.id || value.source_id === reply.id));
      if (!found || found[1].decision.actor !== giver.id) {
        return { kept: false, filename: path, result: refusal(event, "the delegation does not exist or is not yours") };
      }
      const revoked = decision(context, giver.id, found[1].id, "resolve", { id: "sha256:" + key, name: "revoke-delegation" });
      const entry: Entry = { schema_version: 1, kind: "delegation-revoke", repository: event.repository, pr: context.pr.number,
        source_id: event.source_id, content_digest: event.content_digest, id: found[1].id, at: event.created_at, actor: giver.id, decision: revoked };
      result = { decision: revoked, observation: observation(event), findings: [] };
      if (await store.write(snapshot, { [path]: jcs(entry) + "\n" }, "tenet: delegation revoke")) return { kept: true, filename: path, result };
    }
    if (retry < 8) await wait();
  }
  return { kept: false, filename: path, result: { ...result, decision: null } };
}

export function delegationNeeded(snapshot: RecordsSnapshot, repository: string, work: string): boolean {
  return entries(snapshot, repository).some(([, value]) => {
    if (value.kind !== "delegation-grant") return false;
    const scope = object(value.decision.scope);
    return scope?.work === "*" || Array.isArray(scope?.work) && scope.work.includes(work);
  });
}

export function delegationActors(
  snapshot: RecordsSnapshot, context: DelegationContext | undefined, request: DecisionRequest, at: string,
  required: "forge-verified" | "person-present" = "forge-verified",
  committers?: readonly string[],
): { actors: string[]; via: Record<string, string> } {
  if (!context || !canDelegate(request.decision_name ?? request.decision_kind)) return { actors: [], via: {} };
  const all = entries(snapshot, request.repository);
  const name = request.decision_name ?? request.decision_kind;
  const records: DelegationRecord[] = all.flatMap(([, value]) => {
    // A grant stands while the target's tenet.yaml keeps the content it had when the grant was made.
    if (value.kind !== "delegation-grant" || !context.policyDigest || value.policy_digest !== context.policyDigest) return [];
    const scope = object(value.decision.scope);
    if (value.decision.target !== name || !scope || scope.work !== "*" &&
        (!Array.isArray(scope.work) || !scope.work.includes(request.work))) return [];
    const withdrawals = all.flatMap(([, item]) => item.kind === "delegation-revoke" && item.id === value.id &&
      item.actor === value.decision.actor && Number.isFinite(Date.parse(item.at)) ? [item.at] : [])
      .sort((left, right) => Date.parse(left) - Date.parse(right));
    // The pure rule compares revisions; the content check above has taken its place for grants.
    const current = { ...value.decision, proof: { ...value.decision.proof, policy_revision: request.policy_revision } };
    return [{ decision: current, issued_at: value.issued_at, ...(withdrawals[0] ? { withdrawn_at: withdrawals[0] } : {}) }];
  });
  if (!records.length) return { actors: [], via: {} };
  const known = committers ?? (typeof context.committers === "function" ? undefined : context.committers);
  const result = delegatedActors({ records, owners: context.policy.owners ?? [], holders: request.allowed_actors,
    name, work: request.work, at, change_author: context.pr.author ?? "",
    committers: known, bots: context.policy.bots ?? [], policy_revision: request.policy_revision,
    required_strength: required });
  return { actors: result.actors, via: result.via };
}

export function storedDelegationAllows(
  files: Iterable<readonly [string, unknown]>, repository: string, name: string, work: string,
  policyDigest: string | undefined, holders: readonly string[],
  decision: Decision | Record<string, unknown>, at: number | null,
  required?: "forge-verified" | "person-present",
): boolean {
  const fields = object(decision) ?? {};
  const id = fields["x-delegation"];
  if (typeof id !== "string" || fields["x-delegation-authorship"] !== true || at === null ||
      !Number.isFinite(at) || !canDelegate(name)) return false;
  const all = entriesFrom(files, repository).map(([, value]) => value);
  const copies = all.filter((item): item is Entry & Grant => item.kind === "delegation-grant" && item.id === id);
  if (new Set(copies.map((item) => jcs([item.decision, item.issued_at, item.giver_accounts ?? [], item.receiver_accounts ?? [], item.policy_digest ?? ""]))).size !== 1) return false;
  const grant = copies[0];
  if (!grant || grant.kind !== "delegation-grant" || !validate("decision", grant.decision).ok) return false;
  const answerStrength = object(fields.proof)?.strength;
  const strength = required ?? (answerStrength === "person-present" ? "person-present" : "forge-verified");
  if (grant.decision.proof.strength !== "person-present" &&
      !(grant.decision.proof.strength === "forge-verified" && strength === "forge-verified")) return false;
  const scope = object(grant.decision.scope);
  if (!scope || scope.to !== fields.actor || !holders.includes(grant.decision.actor) ||
      grant.decision.target !== name || !policyDigest || grant.policy_digest !== policyDigest ||
      scope.work !== "*" && (!Array.isArray(scope.work) || !scope.work.includes(work))) return false;
  const issued = Date.parse(grant.issued_at), expiry = Date.parse(grant.decision.expiry ?? "");
  if (!Number.isFinite(issued) || !Number.isFinite(expiry) || at < issued || at >= expiry) return false;
  return !all.some((item) => item.kind === "delegation-revoke" && item.id === id &&
    item.actor === grant.decision.actor && Number.isFinite(Date.parse(item.at)) && at >= Date.parse(item.at));
}

export type DelegationHealthContext = {
  policyRevision: string;
  /** `policyDigestAt` of the current target commit; grants are compared by it. */
  policyDigest?: string | undefined;
  owners: readonly { id: string; forge_accounts?: readonly string[] }[];
  author?: string;
  committers?: readonly string[];
  bots?: readonly { forge_accounts?: readonly string[] }[];
};

export function delegationGiverAccount(
  files: Iterable<readonly [string, unknown]>, repository: string, pr: number, decision: Decision, at: string,
  context?: DelegationHealthContext,
): string | undefined {
  if (!context || !context.author || !context.committers?.length || context.committers.some((login) => !login) ||
      decision.proof.policy_revision !== context.policyRevision) return undefined;
  const values = [...files];
  const grant = entriesFrom(values, repository).find(([, value]) => value.kind === "delegation-grant" &&
    value.id === Reflect.get(decision, "x-delegation"))?.[1];
  if (!grant || grant.kind !== "delegation-grant" || !storedDelegationAllows(values, repository, decision.name ?? decision.kind,
      "pr-" + pr, context.policyDigest, [grant.decision.actor], decision, Date.parse(at))) return undefined;
  const giver = context.owners.find((owner) => owner.id === grant.decision.actor);
  const receiver = context.owners.find((owner) => owner.id === object(grant.decision.scope)?.to);
  const giverAccounts = [...new Set([...(grant.giver_accounts ?? []), ...(giver?.forge_accounts ?? [])])];
  const receiverAccounts = [...new Set([...(grant.receiver_accounts ?? []), ...(receiver?.forge_accounts ?? [])])];
  // Both must still be owners under the target branch's policy, whatever the grant recorded.
  if (!giver || !receiver || !giverAccounts.length || !receiverAccounts.length) return undefined;
  const writers = [context.author, ...context.committers];
  const bots = (context.bots ?? []).flatMap((bot) => bot.forge_accounts ?? []);
  if ([...giverAccounts, ...receiverAccounts].some((account) => [...writers, ...bots].some((other) => sameLogin(account, other)))) return undefined;
  return giverAccounts[0];
}
