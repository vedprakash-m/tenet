/**
 * Integration facts and their replay (CP-0063 step 3). It records and reports; it merges nothing and reads no
 * network beyond the two stores it is given.
 *
 * The signed receipt in the evidence store is the authority. The index on the records ref only remembers when a
 * commit was first observed, where its receipt is and whether a competing one was delivered.
 */
import { jcs, sha256 } from "../core/hash.js";
import { signReceipt, verifyReceipt, type ReceiptKey, type SignedReceipt } from "../core/sign.js";
import { evidenceFilePath, evidenceRef, keepEvidence } from "./evidence.js";
import type { ReadinessIssue } from "./health-readiness.js";
import type { RecordsStore } from "./records.js";

export type Integration = {
  commit: string;
  first_parent: string;
  /** Present only when the forge or host gave a trusted integration time. */
  fact?: { integrated_at: string; work_ids: string[]; evaluation_id: string; waiver_decision_ids: string[] };
};

type Head = { commit: string; seq: number };
type State = "verified" | "unknown" | "declined";
type Row = { commit: string; state: State; first_observed_at: string | null; reason?: string };
type Index = {
  schema_version: 1; integration_commit: string; first_observed_at: string;
  evidence_store_path: string | null; receipt_digest: string | null; conflicts: string[];
};
type Input = {
  repository: string; default_branch: string;
  anchor: Head;
  inventory: readonly Integration[];
  records: RecordsStore; evidence: RecordsStore;
  signingKey?: ReceiptKey; verifyKey: ReceiptKey;
  now: Date;
};

const gracePeriodMs = 24 * 60 * 60 * 1000;
const attempts = 5;
const indexPath = (commit: string) => `health/integrations/${commit}.json`;
const storePath = (commit: string) => `${evidenceRef}/${commit}/work-integrated.json`;
const sorted = (values: readonly string[]) => [...new Set(values)].sort();

function parse<T>(text: string | undefined): T | null {
  if (text === undefined) return null;
  try { return JSON.parse(text) as T; }
  catch { return null; }
}

const text = (value: unknown) => typeof value === "string" && value !== "";
const time = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));
const texts = (value: unknown) => Array.isArray(value) && value.every(text);
const count = (value: unknown) => Number.isSafeInteger(value);
/** The version 1 data of `work.integrated`, and nothing else. */
const shape: Record<string, (value: unknown) => boolean> = {
  schema_version: (value) => value === 1, repository: text, default_branch: text, integration_commit: text,
  first_parent_commit: text, prev_integration_commit: text, seq: count, integrated_at: time, first_observed_at: time,
  work_ids: texts, evaluation_id: text, waiver_decision_ids: texts, evidence_store_path: text,
};

function isIntegration(receipt: Record<string, unknown>, commit: string): boolean {
  const data = receipt.data as Record<string, unknown> | undefined;
  return receipt.type === "work.integrated" && receipt.id === "work-integrated" && receipt.subject === commit &&
    !!data && typeof data === "object" && Object.keys(data).length === Object.keys(shape).length &&
    Object.entries(shape).every(([key, holds]) => holds(data[key])) &&
    data.integration_commit === commit && data.evidence_store_path === storePath(commit);
}

/** What a receipt says, apart from when this recorder first saw the commit. */
function tuple(data: Record<string, unknown>): string {
  const { first_observed_at: _, ...immutable } = data;
  return jcs(immutable);
}

type Stored = { commit: string; index: string | undefined; receipt: string | undefined; verifyKey: ReceiptKey | undefined };

/** Whether this is a signed `work.integrated` receipt for the commit, at its own place in the store. */
function trustedReceipt(value: SignedReceipt | null, commit: string, verifyKey: ReceiptKey): boolean {
  return !!value?.receipt && !!value.envelope && value.envelope.store_path === storePath(commit) &&
    verifyReceipt({ ...value, key: verifyKey }).valid && isIntegration(value.receipt, commit);
}

/** Why what is already kept for a commit cannot be believed. Replay and the adoption list ask the same question. */
function keptProblem({ commit, index, receipt, verifyKey }: Stored): string | undefined {
  const entry = parse<Index>(index);
  if (index !== undefined && entry?.integration_commit !== commit) return "the index entry is unreadable";
  if (receipt === undefined) return entry?.receipt_digest ? "the indexed receipt is missing" : undefined;
  if (!verifyKey) return "the receipt could not be checked";
  return trustedReceipt(parse<SignedReceipt>(receipt), commit, verifyKey) ? undefined : "the receipt does not verify";
}

/** Everything replay would call a gap or a conflict among the commits up to a start, newest first. */
export async function openIntegrations(input: {
  commits: readonly { commit: string; first_parent: string }[];
  records: Pick<RecordsStore, "read">; evidence: Pick<RecordsStore, "read"> | undefined;
  verifyKey: ReceiptKey | undefined; repository: string; default_branch: string;
}): Promise<string[]> {
  const records = await input.records.read(input.commits.map(({ commit }) => indexPath(commit)));
  const files = input.commits.map(({ commit }) => evidenceFilePath(storePath(commit)));
  const evidence = await input.evidence?.read(files);
  return input.commits.flatMap(({ commit, first_parent }) => {
    const index = records.files[indexPath(commit)];
    const receipt = evidence?.files[evidenceFilePath(storePath(commit))];
    if (index === undefined && receipt === undefined) return [];
    const entry = parse<Index>(index);
    const data = parse<SignedReceipt>(receipt)?.receipt?.data as Record<string, unknown> | undefined;
    const problem = !evidence && entry?.receipt_digest ? "the receipt could not be checked"
      : keptProblem({ commit, index, receipt, verifyKey: input.verifyKey }) ??
        (entry?.conflicts?.length ? "a competing receipt was delivered"
          : !data ? "no trusted receipt"
          : data.repository !== input.repository || data.default_branch !== input.default_branch ||
            data.first_parent_commit !== first_parent || data.prev_integration_commit !== first_parent
            ? "it does not follow the commit before it" : undefined);
    return problem ? [`${problem} for ${commit}`] : [];
  });
}

export async function replayIntegrations(input: Input): Promise<{ integrations: Row[]; head: Head; issues: ReadinessIssue[] }> {
  const integrations: Row[] = [];
  const issues: ReadinessIssue[] = [];
  let head = input.anchor;
  let unbroken = true;
  let previous = input.anchor.commit;
  for (const [position, integration] of input.inventory.entries()) {
    const seq = input.anchor.seq + position + 1;
    const found = await replayOne(input, integration, previous, seq);
    previous = integration.commit;
    const age = input.now.getTime() - Date.parse(found.first_observed_at ?? "");
    const state: State = found.verified ? "verified" : age >= gracePeriodMs ? "declined" : "unknown";
    integrations.push({ commit: integration.commit, state, first_observed_at: found.first_observed_at,
      ...found.reason ? { reason: found.reason } : {} });
    unbroken &&= found.verified;
    if (unbroken) head = { commit: integration.commit, seq };
    if (found.provenance) issues.push({ id: integration.commit, kind: "provenance", areas: null });
    else if (!found.verified) {
      issues.push({ id: integration.commit, kind: "gap", areas: null, first_observed_at: found.first_observed_at });
    }
  }
  return { integrations, head, issues };
}

type Found = { verified: boolean; provenance: boolean; first_observed_at: string | null; reason?: string };

async function replayOne(input: Input, integration: Integration, previous: string, seq: number): Promise<Found> {
  const { commit } = integration;
  const name = indexPath(commit);
  const path = storePath(commit);
  // Only a time that is durably recorded is reported, so only it can start the deadline.
  let durable: string | null = null;
  // The last pass writes nothing: a store that refuses every write is read once more and the receipt decides.
  for (let attempt = 0; attempt <= attempts; attempt += 1) {
    // Every attempt starts from the current tips, so a lost race is decided again from what won it.
    const records = await input.records.read([name]);
    const index = parse<Index>(records.files[name]);
    const file = evidenceFilePath(path);
    const stored = (await input.evidence.read([file])).files[file];
    let signed = parse<SignedReceipt>(stored);
    const trusted = (value: SignedReceipt | null) => trustedReceipt(value, commit, input.verifyKey);
    const problem = keptProblem({ commit, index: records.files[name], receipt: stored, verifyKey: input.verifyKey });
    if (problem) {
      return { verified: false, provenance: true, first_observed_at: index?.first_observed_at ?? null, reason: problem };
    }
    const kept = signed?.receipt.data as Record<string, unknown> | undefined;
    // The first trusted observation is never replaced: the index holds it, or the receipt made before the index was.
    durable = index?.first_observed_at ?? (kept?.first_observed_at as string | undefined) ?? null;
    const observed = durable ?? input.now.toISOString();

    const fact = integration.fact;
    const delivered = fact && Number.isFinite(Date.parse(fact.integrated_at)) ? {
      schema_version: 1, repository: input.repository, default_branch: input.default_branch,
      integration_commit: commit, first_parent_commit: integration.first_parent, prev_integration_commit: previous, seq,
      integrated_at: fact.integrated_at, first_observed_at: observed, work_ids: sorted(fact.work_ids),
      evaluation_id: fact.evaluation_id, waiver_decision_ids: sorted(fact.waiver_decision_ids), evidence_store_path: path,
    } : null;

    let reason: string | undefined;
    if (!signed && delivered && input.signingKey && integration.first_parent === previous) {
      signed = signReceipt({ type: "work.integrated", id: "work-integrated", subject: commit, data: delivered },
        input.signingKey);
      // The signed bytes are kept before the index names them.
      let kept = false;
      if (trusted(signed)) {
        try {
          kept = await keepEvidence(input.evidence, signed, async () => {});
        } catch (error) {
          // Another recorder stored its receipt first. Start again, so this one is compared with it and recorded.
          if ((await input.evidence.read([file])).files[file] === undefined) throw error;
          continue;
        }
      }
      if (!kept) {
        signed = null;
        reason = "the receipt was not kept";
      }
    }
    const data = signed?.receipt.data as Record<string, unknown> | undefined;
    const competing = !!data && !!delivered && tuple(data) !== tuple(delivered)
      ? sha256(tuple(delivered)) : null;
    // A receipt, or with none the inventory itself, must follow what precedes it.
    const linked = integration.first_parent === previous;
    const chained = linked && (!data || data.repository === input.repository && data.default_branch === input.default_branch &&
      data.integration_commit === commit && data.first_parent_commit === integration.first_parent &&
      data.prev_integration_commit === previous && data.seq === seq);
    const conflicts = sorted([...index?.conflicts ?? [], ...competing ? [competing] : []]);
    const next: Index = {
      schema_version: 1, integration_commit: commit, first_observed_at: observed,
      evidence_store_path: signed ? path : null, receipt_digest: signed ? sha256(jcs(signed.receipt)) : null, conflicts,
    };
    const content = `${jcs(next)}\n`;
    let indexed = content === records.files[name];
    if (!indexed && attempt < attempts) {
      if (!await input.records.write(records, { [name]: content }, `tenet: integration ${commit}`)) continue;
      indexed = true;
    }
    // Only a time that is written somewhere, in the index or in a receipt, is reported.
    const firstSeen = indexed ? observed : durable ?? (data?.first_observed_at as string | undefined) ?? null;
    // A conflict no write kept would be gone at the next replay without this delivery, so it is said now.
    if (competing && !indexed && !index?.conflicts.includes(competing)) {
      return { verified: false, provenance: true, first_observed_at: firstSeen,
        reason: "a competing receipt was delivered and could not be recorded" };
    }
    if (!chained) {
      return { verified: false, provenance: true, first_observed_at: firstSeen, reason: "it does not follow the commit before it" };
    }
    // Conflicting authority is held: it verifies nothing until a person resolves it.
    if (conflicts.length) {
      return { verified: false, provenance: true, first_observed_at: firstSeen, reason: "a competing receipt was delivered" };
    }
    return { verified: !!signed, provenance: false, first_observed_at: firstSeen,
      ...signed ? {} : { reason: reason ?? (indexed ? "no trusted receipt" : "the index was not written") } };
  }
  return { verified: false, provenance: false, first_observed_at: durable, reason: "the index was not written" };
}
