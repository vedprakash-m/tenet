import { jcs, sha256 } from "../core/hash.js";
import { fail } from "../core/output.js";
import { catFileBatch, git } from "../core/git.js";
import type { Event } from "../types/generated.js";
import type { RecordsSnapshot, RecordsStore } from "./records.js";
import { projectContinuingPromise, type PromiseObservation as ProjectedObservation } from "./continuing-promises.js";
import { decisionRevision, sameLogin } from "./decisions.js";
import { attributedStrength } from "./person-present.js";

export type PromotedPromise = {
  id: string;
  claim_id: string;
  owner?: string;
  proving_cases: string[];
  selector?: Record<string, unknown>;
  promoted_at: string;
  state: "held";
};

type PromiseDecision = {
  name: string;
  kind: string;
  actor: string;
  at: string;
  proof?: { strength?: string };
  local?: boolean;
  level?: string;
  owners?: readonly { id: string; name?: string; forge_accounts?: readonly string[] }[];
  replacement?: { id: string; proving_cases: string[] };
  evidence?: Array<{ case: string; passed: boolean; at: string }>;
};

export type PromiseObservation = {
  id: string;
  promiseId: string;
  kind: "failure" | "escape" | "incident" | "failed-audit" | "restore";
  source: string;
  observedAt: string;
};

export type PromiseContext = { repository: string; policyRevision: string; filedBy?: string };
export type PromiseRecord = { work: string; observation: PromiseObservation } & Partial<PromiseContext>;

function invalid(message: string): never {
  throw fail("TN-SCHEMA", message, "Repair the continuing-promise record and retry.");
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function utc(value: unknown): number {
  const match = typeof value === "string" ? /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(value) : null;
  if (!match?.[1]) invalid("Promise time must be UTC.");
  const normalized = `${match[1]}.${(match[2] ?? "").padEnd(3, "0")}Z`;
  const time = Date.parse(normalized);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== normalized) invalid("Promise time must be a real UTC instant.");
  return time;
}

function repositoryName(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value);
}

function policyRevision(value: unknown): value is string {
  return typeof value === "string" && /^(?:sha1:[a-f0-9]{40}|sha256:[a-f0-9]{64})$/.test(value);
}

function proofRef(value: unknown): value is string {
  return typeof value === "string" && /^proof\/pr-[1-9][0-9]*\/[a-f0-9]{16}\/[A-Za-z0-9-]+-[1-9][0-9]*\.json$/.test(value);
}

function cases(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || !value.every(nonempty) || new Set(value).size !== value.length) {
    invalid("A continuing promise needs distinct proving cases.");
  }
  return value as string[];
}

export function isPromiseObservation(data: Record<string, unknown>): boolean {
  return data.kind === "x-promise-observation" || data.kind === "promise-observation";
}

export function isPromiseEvidence(data: Record<string, unknown>): boolean {
  return data.kind === "promise-evidence";
}

export function validPromiseEvidence(data: Record<string, unknown>): boolean {
  return nonempty(data.promise ?? data.promise_id) && nonempty(data.case) && ["pass", "fail"].includes(String(data.result)) &&
    proofRef(data["x-recorder-proof"]);
}

export function promiseObservation(data: Record<string, unknown>, fallbackId?: string): PromiseObservation {
  const id = data.id ?? data["x-id"] ?? fallbackId;
  const promiseId = data.promiseId ?? data.promise_id ?? data.promise ?? data["x-promise"] ?? data["x-promise-id"];
  const kind = isPromiseObservation(data) ? data["x-kind"] ?? data.observation : data.kind;
  const source = data.source ?? data["x-source"];
  const observedAt = data.observedAt ?? data.observed_at ?? data["x-observed-at"];
  if (!nonempty(id) || !nonempty(promiseId) || !nonempty(source) || !nonempty(observedAt) ||
      !["failure", "escape", "incident", "failed-audit", "restore"].includes(String(kind))) invalid("Invalid promise observation.");
  utc(observedAt);
  return { id, promiseId, kind: kind as PromiseObservation["kind"], source, observedAt };
}

function validWork(work: string): boolean {
  return /^(?:pr-[1-9][0-9]*|CP-[0-9A-HJKMNP-TV-Z]{4,52})$/.test(work);
}

export async function mergedPromiseObservations(input: { cwd: string; commit: string; records: string }):
  Promise<{ admitted: PromiseRecord[]; refused: string[] }> {
  const records = input.records.replaceAll("\\", "/").replace(/\/+$/, "");
  const root = records === "." ? "" : records + "/";
  const options = { cwd: input.cwd, env: { GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" } };
  const names = (await git(["--literal-pathspecs", "diff", "--name-only", "--no-renames", "--diff-filter=AM", "-z",
    `${input.commit}^1`, input.commit, "--", `${root}packets/`, `${root}events/`], options)).split("\0").filter(Boolean);
  const paths = names.filter((name) => {
    const path = name.startsWith(root) ? name.slice(root.length) : "";
    return /^(?:packets\/[^/]+\/events|events\/\d{4}-\d{2})\/[0-7][0-9A-HJKMNP-TV-Z]{25}\.json$/.test(path);
  });
  const blobs = await catFileBatch(input.commit, paths, options);
  const admitted: PromiseRecord[] = [];
  const refused: string[] = [];
  for (const [name, bytes] of blobs) {
    let event: Record<string, unknown>;
    try { event = object(JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes))) ?? {}; }
    catch { continue; }
    const data = object(event.data);
    if (event.type !== "evidence.recorded" || !data || !isPromiseObservation(data)) continue;
    const id = name.slice(name.lastIndexOf("/") + 1, -5);
    if (event.by !== "verifier" || data["x-verifier"] !== true) {
      refused.push(`${id}: only a verifier may admit it`);
      continue;
    }
    try {
      const work = event.work;
      const packet = /^packets\/([^/]+)\/events\//.exec(name.slice(root.length))?.[1];
      if (event.id !== id || !nonempty(work) || !validWork(work) || (packet && packet !== work && !packet.startsWith(work + "-"))) {
        invalid(`Invalid merged promise observation ${name}.`);
      }
      const observation = promiseObservation(data, id);
      const filedBy = data["x-actor"];
      if (!nonempty(filedBy)) invalid(`Invalid promise observation actor ${name}.`);
      admitted.push({ work, observation, ...(nonempty(filedBy) ? { filedBy } : {}) });
    } catch (error) {
      // One report that cannot be read must not cost the others; it is named instead.
      refused.push(`${id}: ${error instanceof Error ? error.message : "unreadable"}`);
    }
  }
  return { admitted, refused };
}

export function promoteContinuingPromises(events: readonly Event[], close: Pick<Event, "work" | "time" | "data">, verified: boolean): PromotedPromise[] {
  if (!verified || !["checked", "integrated"].includes(String(close.data?.endpoint))) return [];
  const claims = new Map<string, Record<string, unknown>>();
  for (const event of events) {
    if (event.type !== "claim.stated" || event.work !== close.work) continue;
    const claim = object(event.data?.claim);
    if (claim?.lifetime !== "continuing") continue;
    if (!nonempty(claim.id)) invalid("A continuing claim needs an ID.");
    const previous = claims.get(claim.id);
    if (previous && jcs(previous) !== jcs(claim)) invalid(`Continuing claim ${claim.id} has conflicting declarations.`);
    claims.set(claim.id, claim);
  }
  if (!claims.size) return [];
  const time = close.time;
  utc(time);
  return [...claims.values()].map((claim) => {
    const selector = object(claim.selector);
    return {
      id: `sha256:${sha256(jcs([close.work, claim.id]))}`,
      claim_id: claim.id as string,
      ...(nonempty(claim.owner) ? { owner: claim.owner } : {}),
      proving_cases: cases(claim["x-proving-cases"]),
      ...(selector ? { selector } : {}),
      promoted_at: time!,
      state: "held" as const,
    };
  }).sort((left, right) => left.id.localeCompare(right.id));
}

export function promotedPromise(events: readonly Event[], id: string): PromotedPromise | undefined {
  for (const event of [...events].reverse()) {
    const records = event.data?.["x-continuing-promises"];
    if (!Array.isArray(records)) continue;
    const record = records.find((item) => object(item)?.id === id);
    if (record) return record as PromotedPromise;
  }
  return undefined;
}

export function promiseDecisionEvidence(events: readonly Event[], id: string): Array<{ case: string; passed: boolean; at: string }> {
  return events.flatMap((event) => {
    const data = event.data;
    if (event.type !== "evidence.recorded" || data?.kind !== "promise-evidence" ||
        (data.promise ?? data.promise_id) !== id || !nonempty(data.case) || !event.time ||
        !proofRef(data["x-recorder-proof"]) || (event.by === "verifier" ?
          data["x-verifier"] !== true || !nonempty(data["x-actor"]) : event.by !== "tenet-recorder")) return [];
    return [{ case: data.case, passed: data.result === "pass", at: event.time }];
  });
}

export async function verifiedPromiseDecisionEvidence(cwd: string, events: readonly Event[], id: string):
  Promise<Array<{ case: string; passed: boolean; at: string }>> {
  const evidence: Array<{ case: string; passed: boolean; at: string }> = [];
  for (const event of events) {
    const entry = promiseDecisionEvidence([event], id)[0];
    const ref = event.data?.["x-recorder-proof"];
    if (!entry || !entry.passed || !proofRef(ref)) continue;
    const card = await recorderProof(cwd, ref);
    if (card?.items?.some((item) => item.id === entry.case && item.result === "passed")) evidence.push(entry);
  }
  return evidence;
}

export async function keepPromiseObservation(
  store: Pick<RecordsStore, "read" | "write">, work: string, observation: PromiseObservation, actor: string,
  context: Partial<PromiseContext> = {},
): Promise<{ path: string; kept: boolean }> {
  if (actor !== "verifier") {
    throw fail("TN-WORK-AUTHORITY", "Only the verifier may admit a continuing-promise observation.", "Have the verifier record the source and time.");
  }
  if (!validWork(work)) invalid("Invalid promise work ID.");
  if (!repositoryName(context.repository) || !policyRevision(context.policyRevision) || !nonempty(context.filedBy)) {
    invalid("A promise observation needs its repository, policy revision and filing actor.");
  }
  observation = promiseObservation(observation);
  const path = `promises/${work}/observations/${sha256(jcs([work, observation.id]))}.json`;
  for (let retry = 0; retry < 9; retry += 1) {
    const snapshot = await store.read([path]);
    const files = promiseRecordFiles(snapshot, [{ work, observation, ...context }]);
    if (!Object.keys(files).length) return { path, kept: true };
    if (await store.write(snapshot, files, `tenet: promise observation ${work}`)) return { path, kept: true };
  }
  return { path, kept: false };
}

export function promiseRecordFiles(snapshot: RecordsSnapshot, observations: readonly PromiseRecord[]): Record<string, string> {
  const files: Record<string, string> = {};
  for (const { work, observation, repository, policyRevision: revision, filedBy } of observations) {
    if (!validWork(work)) invalid("Invalid promise work ID.");
    const parsed = promiseObservation(observation);
    if (!repositoryName(repository) || !policyRevision(revision) || !nonempty(filedBy)) {
      invalid(`Invalid promise observation provenance for ${work}.`);
    }
    const path = `promises/${work}/observations/${sha256(jcs([work, parsed.id]))}.json`;
    const body = jcs({ ...parsed, actor: "verifier", repository, policy_revision: revision, filed_by: filedBy }) + "\n";
    const previous = files[path] ?? snapshot.files[path];
    if (previous !== undefined) {
      if (previous !== body) invalid(`Promise observation ${parsed.id} already holds different content.`);
      continue;
    }
    files[path] = body;
  }
  return files;
}

export async function projectStoredPromise(
  store: Pick<RecordsStore, "read">, work: string, promise: { id: string; promotedAt: string }, asOf: string,
  context: Pick<PromiseContext, "repository"> & Partial<Pick<PromiseContext, "policyRevision">>,
) {
  if (!validWork(work)) invalid("Invalid promise work ID.");
  if (!repositoryName(context?.repository) || context.policyRevision !== undefined && !policyRevision(context.policyRevision)) {
    invalid("Promise projection needs a repository and any supplied policy revision must be valid.");
  }
  const prefix = `promises/${work}/observations/`;
  const snapshot = await store.read([prefix]);
  const observations: ProjectedObservation[] = Object.entries(snapshot.files).filter(([name]) => name.startsWith(prefix)).map(([name, raw]) => {
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { invalid(`Invalid stored promise observation ${name}.`); }
    const value = object(parsed);
    if (!value || value.actor !== "verifier" || !nonempty(value.id) ||
        !nonempty(value.promiseId) || !nonempty(value.source) || !nonempty(value.observedAt) ||
        !["failure", "escape", "incident", "failed-audit", "restore"].includes(String(value.kind)) ||
        name !== prefix + sha256(jcs([work, value.id])) + ".json" ||
        !repositoryName(value.repository) || !policyRevision(value.policy_revision) || !nonempty(value.filed_by)) invalid(`Invalid stored promise observation ${name}.`);
    if (value.repository.toLowerCase() !== context.repository.toLowerCase()) return [];
    utc(value.observedAt);
    return [{ id: value.id, promiseId: value.promiseId, kind: value.kind as ProjectedObservation["kind"], observedAt: value.observedAt }];
  }).flat();
  return projectContinuingPromise(promise, observations, asOf);
}

export function applyPromiseDecision(
  promise: { id: string; owner?: string; proving_cases: string[]; promoted_at: string },
  decision: PromiseDecision,
): { state: "retired" | "replaced"; promise: string; replacement?: { id: string; proving_cases: string[] } } {
  const owners = decision.owners ?? [];
  const matching = owners.filter((entry) => entry.id === promise.owner || entry.name === promise.owner ||
    entry.forge_accounts?.some((account) => sameLogin(account, promise.owner ?? "")));
  const owner = matching.length === 1 ? matching[0] : undefined;
  const actor = owners.filter((entry) => entry.id === decision.actor || entry.name === decision.actor ||
    entry.forge_accounts?.some((account) => sameLogin(account, decision.actor)));
  const owns = decision.owners === undefined ? nonempty(promise.owner) && decision.actor === promise.owner :
    owner && actor.length === 1 && actor[0] === owner;
  if (!owns || decision.kind !== "approve" ||
      (decision.proof?.strength === "local" ? !decision.local || !["observe", "protect"].includes(decision.level ?? "") :
       !attributedStrength(decision.proof?.strength, decision.level))) {
    throw fail("TN-WORK-AUTHORITY", "Only the promise owner may approve replacement or retirement.", "Ask the owner to approve this promise.");
  }
  const at = utc(decision.at);
  if (at <= utc(promise.promoted_at)) invalid("A promise decision must follow promotion.");
  if (decision.name === "retire-promise") return { state: "retired", promise: promise.id };
  if (decision.name !== "replace-promise" || !decision.replacement || !nonempty(decision.replacement.id)) invalid("Unknown promise decision.");
  const replacement = decision.replacement!;
  const required = cases(replacement.proving_cases);
  const covered = new Set<string>();
  for (const evidence of decision.evidence ?? []) {
    const time = utc(evidence.at);
    if (evidence.passed && time > utc(promise.promoted_at) && time <= at && required.includes(evidence.case)) covered.add(evidence.case);
  }
  if (covered.size !== required.length) invalid("Replacement needs fresh passing evidence for every proving case.");
  return { state: "replaced", promise: promise.id, replacement: { id: replacement.id, proving_cases: required } };
}

type PromiseProof = { evaluation_id?: string; tested?: { commit?: string; head?: string };
  tests?: { failed?: number; total?: number }; rules?: Array<{ would_block?: boolean }>; items?: Array<{ id?: string; result?: string }> };

async function recorderProof(cwd: string, ref: string): Promise<PromiseProof | undefined> {
  if (!proofRef(ref)) return undefined;
  const tip = await git(["rev-parse", "--verify", "--quiet", "refs/tenet/records^{commit}"], { cwd, env: { GIT_NO_LAZY_FETCH: "1" } })
    .then((value) => value.trim(), () => "");
  if (!tip) return undefined;
  const blob = (await catFileBatch(tip, [ref], { cwd, allowMissing: true, env: { GIT_NO_LAZY_FETCH: "1" } })).get(ref);
  if (!blob) return undefined;
  const { readProofRecord } = await import("./records.js");
  const card = readProofRecord(ref, blob).data as PromiseProof;
  if (!card.evaluation_id || ref.split("/")[2] !== card.evaluation_id || !card.tested?.commit || !card.tests?.total ||
      card.tests.failed !== 0 || card.rules?.some((rule) => rule.would_block) ||
      card.items?.some((item) => item.result !== "passed")) return undefined;
  return card;
}

export async function recorderCloseProof(cwd: string, gate: Event | undefined): Promise<boolean> {
  const ref = gate?.data?.["x-recorder-proof"];
  if (gate?.by !== "tenet-recorder" || !proofRef(ref)) return false;
  const card = await recorderProof(cwd, ref);
  if (!card?.tested?.commit) return false;
  const subject = object(gate?.data?.subject);
  return !subject?.digest || subject.digest === decisionRevision(card.tested.commit);
}
