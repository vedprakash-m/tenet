/** The recorder's area health from one run on the protected default branch. */
export type ObservedAreaHealth = "ready" | "unknown" | "declined";
export type ReadinessHealth = {
  repository: string;
  policy_digest: string;
  run_id: string;
  attempt: number;
  started_at: string;
  observed_at: string;
  areas: Readonly<Record<string, ObservedAreaHealth>>;
};

const stamp = (time: string) => time.replace(/[-:.]/g, "");
export const readinessHealthIdPrefix = "readiness-health-";
export const readinessHealthMaxAge = 7 * 24 * 60 * 60 * 1000;

export function readinessCommitDigest(commit: string): string {
  return `${commit.length === 40 ? "sha1" : "sha256"}:${commit}`;
}

export function readinessHealthReceipt(commit: string, payload: ReadinessHealth) {
  const attempt = String(payload.attempt).padStart(3, "0");
  const run = payload.run_id.padStart(20, "0");
  return {
    id: `${readinessHealthIdPrefix}${stamp(payload.started_at)}-${run}-${attempt}-${stamp(payload.observed_at)}`,
    kind: "observation",
    subject: { kind: "commit", digest: readinessCommitDigest(commit) },
    claims: ["readiness:health"],
    method: "observe",
    result: "pass",
    producer: { source: "ci" },
    "x-readiness-health": payload,
  };
}
