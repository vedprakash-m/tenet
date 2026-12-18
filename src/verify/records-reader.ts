import { randomUUID } from "node:crypto";
import { catFileBatch, git } from "../core/git.js";
import { jcs, sha256 } from "../core/hash.js";
import { receiptStorePath, verifyReceipt, type ReceiptKey, type SignedReceipt } from "../core/sign.js";
import { readProofRecord, recordsRef, type RunLocator } from "./records.js";
import type { ProofCard } from "../types/generated.js";

const local = { GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" };

export async function localRecordsTip(cwd: string, ref = recordsRef): Promise<string | null> {
  try {
    return (await git(["rev-parse", "--verify", "--quiet", ref + "^{commit}"], { cwd, env: local })).trim() || null;
  } catch (error) {
    if (error instanceof Error && Reflect.get(error, "code") === 1) return null;
    throw error;
  }
}

export async function recordsDescendFrom(cwd: string, previous: string | null, candidate: string | null): Promise<boolean> {
  if (previous === null) return true;
  if (candidate === null) return false;
  try {
    await git(["merge-base", "--is-ancestor", previous, candidate], { cwd, env: local });
    return true;
  } catch {
    return false;
  }
}

export async function fetchRecordsWithContinuity(cwd: string): Promise<void> {
  const previous = await localRecordsTip(cwd);
  const incoming = `refs/tenet/staging/read-${randomUUID()}`;
  const options = { cwd, env: local };
  try {
    await git(["fetch", "--no-tags", "--no-write-fetch-head", "origin", `${recordsRef}:${incoming}`], { cwd });
    const candidate = await localRecordsTip(cwd, incoming);
    if (!candidate || !await recordsDescendFrom(cwd, previous, candidate)) {
      throw new Error("Incoming records do not descend from the kept revision");
    }
    await git(["update-ref", recordsRef, candidate, previous ?? "0".repeat(candidate.length)], options);
  } finally {
    await git(["update-ref", "-d", incoming], options);
  }
}

type ExpectedProof = { repository: string; pr: number; head: string };

export function storedProofAuthority(
  expected: ExpectedProof,
  card: ProofCard,
  signed: SignedReceipt | null,
  key: ReceiptKey | null,
): "current" | "history" | "unknown" {
  const head = card.tested.head ?? (card.tested.kind === "head" ? card.tested.commit : undefined);
  if (!head || !signed || !key) return "unknown";
  const { receipt, envelope } = signed;
  const subject = { repository: expected.repository, commit: card.tested.commit, target: card.tested.base };
  if (receipt.repository !== expected.repository || receipt.work !== `pr-${expected.pr}` ||
      receipt.evaluation_id !== card.evaluation_id || receipt.subject_digest !== `sha256:${sha256(jcs(subject))}` ||
      jcs(receipt.subject ?? null) !== jcs(subject) || jcs(receipt.card ?? null) !== jcs(card) ||
      !verifyReceipt({ receipt, envelope, key }).valid) return "unknown";
  return head === expected.head ? "current" : "history";
}

export async function readCurrentEvaluation(
  cwd: string,
  tip: string | null,
  latest: Uint8Array,
  expected: ExpectedProof,
  key: ReceiptKey | null,
): Promise<string | null> {
  if (!tip || !key) return null;
  try {
    if (!await recordsDescendFrom(cwd, await localRecordsTip(cwd), tip)) return null;
    const root = `proof/pr-${expected.pr}`;
    const locator = readProofRecord(`${root}/latest`, latest).data as RunLocator;
    if (!/^[a-zA-Z0-9-]+$/.test(locator.id) || !/^[a-zA-Z0-9-]+$/.test(locator.evaluation_id)) return null;
    const proofPath = `${root}/${locator.evaluation_id}/${locator.id}-${locator.attempt}.json`;
    const options = { cwd, env: local, allowMissing: true };
    const raw = (await catFileBatch(tip, [proofPath], options)).get(proofPath);
    if (!raw) return null;
    const card = readProofRecord(proofPath, raw).data as ProofCard;
    if (card.evaluation_id !== locator.evaluation_id) return null;
    const subject = { repository: expected.repository, commit: card.tested.commit, target: card.tested.base };
    const id = `${locator.evaluation_id}-${locator.id}-${locator.attempt}`;
    const path = receiptStorePath({ subject_digest: `sha256:${sha256(jcs(subject))}`, id }).slice("refs/tenet/evidence/".length);
    const evidence = await localRecordsTip(cwd, "refs/tenet/evidence");
    if (!evidence) return null;
    const bytes = (await catFileBatch(evidence, [path], options)).get(path);
    if (!bytes) return null;
    const signed = JSON.parse(bytes.toString("utf8")) as SignedReceipt;
    return signed.receipt.id === id && storedProofAuthority(expected, card, signed, key) === "current"
      ? card.evaluation_id : null;
  } catch {
    return null;
  }
}
