import { jcs, sha256 } from "../core/hash.js";
import { validate } from "../core/schema.js";
import { countProblems, readMutationReport, type MutationSummary } from "../reports/mutation.js";
import type { Evidence, Subject } from "../types/generated.js";

export type MutationDiagnostic = "TN-REPORT-MISSING" | "TN-REPORT-MALFORMED";
export type MutationRaw = { check: string; dimension: string; digest: string; summary: MutationSummary; problems: string[] };
export type MutationCardEntry = { check: string; dimension: string; evidence: Evidence & { kind: "x-mutation" } };

export function mutationReport(bytes: Uint8Array | undefined, name: string):
  { summary: MutationSummary; problems: string[] } | { diagnostic: MutationDiagnostic } {
  if (!bytes) return { diagnostic: "TN-REPORT-MISSING" };
  try {
    const summary = readMutationReport(bytes, name);
    if (Object.values(summary.counts).some((value) => value !== undefined && value > 20_000) ||
        (summary.catching_tests?.value ?? 0) > 20_000) return { diagnostic: "TN-REPORT-MALFORMED" };
    return { summary, problems: countProblems(summary.counts) };
  } catch {
    return { diagnostic: "TN-REPORT-MALFORMED" };
  }
}

export function mutationCardEntry(raw: MutationRaw, subject: Subject, source: "ci" | "local", run: { id: string; attempt: number }):
  MutationCardEntry {
  const evidence = {
    id: "sha256:" + sha256(jcs([subject, raw.check, run.id, run.attempt, raw.digest])),
    subject, claims: [], kind: "x-mutation" as const, method: "mutation",
    result: raw.problems.length || raw.summary.counts["x-pending"] ? "inconclusive" as const : "unknown" as const,
    producer: { source }, payload: { mutation_counts: raw.summary.counts, ...(raw.summary.catching_tests ? { catching_tests: raw.summary.catching_tests } : {}),
      report_digest: raw.digest },
  };
  if (!validate("evidence", evidence).ok) throw new Error("invalid mutation evidence");
  return { check: raw.check, dimension: raw.dimension, evidence };
}
