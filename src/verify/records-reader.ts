import { randomUUID } from "node:crypto";
import { git } from "../core/git.js";
import { jcs, sha256 } from "../core/hash.js";
import { verifyReceipt, type ReceiptKey, type SignedReceipt } from "../core/sign.js";
import { recordsRef } from "./records.js";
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
    await git(["fetch", "--no-tags", "--no-write-fetch-head", "--refmap=", "origin", `${recordsRef}:${incoming}`], options);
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
