// CP-0065 paired-hunk finding ratchet. Matches base findings inside the old side of an ALG-15 hunk with tested
// findings inside its new side, one to one, so a legacy finding the change merely edited earns credit while a new
// copy of an allowed finding elsewhere does not. Answers to the open questions follow the unapproved decision brief
// in PR #153 (`health-followon-decisions.md`, CP-0065 §§1–6); each is isolated below and named where it is used.
import { jcs } from "../core/hash.js";
import type { Bundle } from "../types/generated.js";

export type PairedHunkMap = NonNullable<Bundle["checks"][number]["paired_hunks"]>;
export type PairedHunk = PairedHunkMap["hunks"][number];
export type PairedOccurrence = PairedHunk["old"][number];

/** What the pinned target and ALG-15 say the evidence must be bound to. */
export type PairedBasis = {
  check: string;
  target_commit: string;
  /** The ALG-15 merge base of target and tested commits (#153 CP-0065 §2). */
  base_commit: string;
  tested_commit: string;
  max_new: number;
  /** Target allowances keyed by fingerprint, renames already resolved (#153 CP-0065 §5). */
  allowances: Readonly<Record<string, number>>;
  /** Protected supervision this run needs before paired credit (#153 CP-0065 §6). */
  supervision?: "not-required" | "required-unproved" | "proved";
};
/** The base side as the evidence claims it, plus the digest of the bytes actually admitted. */
export type PairedBaseEvidence = {
  commit: string | null;
  check: string;
  /** Digest the occurrence map names for the base report. */
  report_sha256: string | null;
  /** Digest of the base report bytes admitted with the bundle; null when they are absent. */
  bytes_sha256: string | null;
  complete: boolean;
} | null;
export type PairedTestedEvidence = {
  commit: string | null;
  report_sha256: string | null;
  bytes_sha256: string | null;
  /** Tested occurrences outside every new hunk: shift-only lines, never new findings. */
  shifted?: number;
};

export type PairedReason =
  | "missing-base-report" | "stale-base-report" | "wrong-base-report" | "base-digest-mismatch"
  | "incomplete-base-report" | "tested-digest-mismatch" | "tested-digest-unverifiable"
  | "wrong-hunk-scope" | "unproved-supervision";

export type PairedOutcome = {
  admission: "refused" | "admitted";
  status: "holding" | "regressed" | "unknown";
  code?: "TN-HEALTH-PROVENANCE" | "TN-GATE-UNKNOWN" | "TN-HEALTH-REGRESSED";
  reason?: string;
  detail?: { check: string; reason: PairedReason; expected_base: string; actual_base: string | null };
  paired: { hunk_id: number; old_index: number; new_index: number }[];
  matched: number;
  credited: number;
  excess: number;
  excessKeys: string[];
  rename_matched: boolean;
  report_binding?: "distinct" | "identical";
};

// Plain-words explanations. The stable machine-readable token is `detail.reason`.
const explain: Record<PairedReason, string> = {
  "missing-base-report": "base occurrence evidence absent",
  "wrong-base-report": "wrong base evidence",
  "stale-base-report": "base report digest is stale for the base subject",
  "base-digest-mismatch": "base report digest does not match the admitted base report",
  "incomplete-base-report": "base report coverage is incomplete",
  "tested-digest-mismatch": "tested report digest does not match the admitted tested report",
  "tested-digest-unverifiable": "tested report digest cannot be verified for the tested subject",
  "wrong-hunk-scope": "tested occurrence is not in a new hunk",
  "unproved-supervision": "paired hunk requires matrix supervision before enforce",
};
const SHIFTED = "unchanged shifted line does not create a new finding";

const bytes = (a: string, b: string): number => Buffer.compare(Buffer.from(a), Buffer.from(b));
const nullable = (a: string | null, b: string | null): number => a === b ? 0 : a === null ? -1 : b === null ? 1 : bytes(a, b);

/** Canonical hunk order (#153 CP-0065 §5): old path, new path, old start, new start, old end, new end; null first. */
export function compareHunks(a: Omit<PairedHunk, "hunk_id" | "old" | "new">, b: typeof a): number {
  return nullable(a.old_path, b.old_path) || nullable(a.new_path, b.new_path) || a.old_start - b.old_start ||
    a.new_start - b.new_start || a.old_end - b.old_end || a.new_end - b.new_end;
}

/** Canonical occurrence order (#153 CP-0065 §5): line, end line, rule, symbol (null first), snippet hash. */
export function compareOccurrences(a: PairedOccurrence, b: PairedOccurrence): number {
  return a.line - b.line || a.end_line - b.end_line || bytes(a.rule_id, b.rule_id) ||
    nullable(a.symbol, b.symbol) || bytes(a.snippet_hash, b.snippet_hash) || bytes(a.fp_key, b.fp_key);
}

/** ALG-15 range for one side of a hunk (#153 CP-0065 §5): `[start, start + count)`, or empty `[start + 1, start + 1)`. */
export function hunkRange(start: number, count: number): [number, number] {
  return count > 0 ? [start, start + count] : [start + 1, start + 1];
}

export const overlaps = (occurrence: Pick<PairedOccurrence, "line" | "end_line">, start: number, end: number): boolean =>
  start < end && occurrence.line < end && occurrence.end_line >= start;

/** Deduplicate exact locations and sort: the canonical form of one hunk side. */
export function canonicalOccurrences(items: readonly PairedOccurrence[]): PairedOccurrence[] {
  const seen = new Map<string, PairedOccurrence>();
  for (const item of items) seen.set(jcs(item), item);
  return [...seen.values()].sort(compareOccurrences);
}

/** An outcome that grants no credit: `detail` carries the #153 CP-0065 §3 provenance shape. */
export function pairedRefusal(basis: Pick<PairedBasis, "check" | "base_commit">, reason: PairedReason, actual: string | null,
  code: "TN-HEALTH-PROVENANCE" | "TN-GATE-UNKNOWN" = "TN-HEALTH-PROVENANCE", text = explain[reason]): PairedOutcome {
  return {
    admission: "refused", status: "unknown", code, reason: text,
    detail: { check: basis.check, reason, expected_base: basis.base_commit, actual_base: actual },
    paired: [], matched: 0, credited: 0, excess: 0, excessKeys: [], rename_matched: false,
  };
}

/** Admission of both sides (#153 CP-0065 §§2–3, §6). Returns a refusal or undefined when both sides are bound. */
function admit(basis: PairedBasis, base: PairedBaseEvidence, tested: PairedTestedEvidence): PairedOutcome | undefined {
  if (basis.supervision === "required-unproved") return pairedRefusal(basis, "unproved-supervision", base?.commit ?? null, "TN-GATE-UNKNOWN");
  if (!base || base.commit === null) return pairedRefusal(basis, "missing-base-report", null);
  if (base.commit !== basis.base_commit || base.check !== basis.check) return pairedRefusal(basis, "wrong-base-report", base.commit);
  if (base.bytes_sha256 === null || base.report_sha256 === null) return pairedRefusal(basis, "missing-base-report", base.commit);
  if (base.report_sha256 !== base.bytes_sha256) return pairedRefusal(basis, "base-digest-mismatch", base.commit);
  if (!base.complete) return pairedRefusal(basis, "incomplete-base-report", base.commit);
  if (tested.commit !== basis.tested_commit || tested.report_sha256 === null || tested.bytes_sha256 === null) {
    return pairedRefusal(basis, "tested-digest-unverifiable", base.commit);
  }
  if (tested.report_sha256 !== tested.bytes_sha256) {
    return pairedRefusal(basis, "tested-digest-mismatch", base.commit);
  }
  return undefined;
}

/**
 * Pairs base and tested occurrences inside each ALG-15 hunk as multisets, caps credit per fingerprint by the target
 * allowance spent in hunk order, and applies `max_new` to every unpaired or uncredited new occurrence.
 */
export function pairHunkFindings(basis: PairedBasis, base: PairedBaseEvidence, tested: PairedTestedEvidence,
  hunks: readonly PairedHunk[]): PairedOutcome {
  const refused = admit(basis, base, tested);
  if (refused) return refused;
  const ordered = hunks.toSorted(compareHunks);
  // Hunk IDs are zero-based in canonical order; every listed occurrence must lie on its own side of its own hunk.
  for (const [index, hunk] of ordered.entries()) {
    const [oldStart, oldEnd] = [hunk.old_start, hunk.old_end];
    const [newStart, newEnd] = [hunk.new_start, hunk.new_end];
    if (hunk.hunk_id !== index || hunk.old.some((item) => !overlaps(item, oldStart, oldEnd)) ||
        hunk.new.some((item) => !overlaps(item, newStart, newEnd))) {
      return pairedRefusal(basis, "wrong-hunk-scope", base?.commit ?? null);
    }
  }
  const remaining = new Map(Object.entries(basis.allowances));
  const outcome: PairedOutcome = {
    admission: "admitted", status: "holding", paired: [], matched: 0, credited: 0, excess: 0,
    excessKeys: [], rename_matched: false,
    ...(base?.bytes_sha256 && tested.bytes_sha256
      ? { report_binding: base.bytes_sha256 === tested.bytes_sha256 ? "identical" as const : "distinct" as const } : {}),
  };
  const excessKeys = new Set<string>();
  for (const hunk of ordered) {
    const old = canonicalOccurrences(hunk.old);
    const added = canonicalOccurrences(hunk.new);
    const used = new Set<number>();
    for (const [newIndex, occurrence] of added.entries()) {
      const oldIndex = old.findIndex((candidate, index) => !used.has(index) && candidate.fp_key === occurrence.fp_key);
      let credited = false;
      if (oldIndex >= 0) {
        used.add(oldIndex);
        outcome.paired.push({ hunk_id: hunk.hunk_id, old_index: oldIndex, new_index: newIndex });
        outcome.matched += 1;
        if (hunk.old_path !== null && hunk.new_path !== null && hunk.old_path !== hunk.new_path) outcome.rename_matched = true;
        const allowance = remaining.get(occurrence.fp_key) ?? 0;
        if (allowance > 0) {
          remaining.set(occurrence.fp_key, allowance - 1);
          outcome.credited += 1;
          credited = true;
        }
      }
      if (!credited) {
        outcome.excess += 1;
        excessKeys.add(occurrence.fp_key);
      }
    }
  }
  outcome.excessKeys = [...excessKeys].sort(bytes);
  if (outcome.excess > basis.max_new) Object.assign(outcome, { status: "regressed", code: "TN-HEALTH-REGRESSED" });
  else if ((tested.shifted ?? 0) > 0) outcome.reason = SHIFTED;
  return outcome;
}

/** Whether the pinned target opts an indicator into paired-hunk enforcement (#153 CP-0065 §6). */
export function pairedHunksEligible(indicator: { kind: string; scope?: string; paired_hunks?: boolean },
  format: string | undefined): boolean {
  return indicator.kind === "finding_set" && indicator.scope === "touched_lines" && indicator.paired_hunks === true &&
    (format === "tenet-health-json" || format === "sarif");
}
