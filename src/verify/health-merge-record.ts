import { git } from "../core/git.js";
import { healthBasisDigest, overlayPath, readOverlay } from "./health-tighten.js";
import { readHealthFloor } from "./health-record.js";
import { evaluateMergeTransition, type MergeBasis, type MergeCandidate } from "./health-transition.js";
import type { ForgeAdapter, WorkflowRun } from "./forge.js";
import type { RecordsSnapshot } from "./records.js";

type ReadRevision = (ref: string, cwd: string) => Promise<string | null>;

export const remoteCandidateRevision: ReadRevision = async (ref, cwd) => {
  if (!/^refs\/[A-Za-z0-9._/-]+$/.test(ref)) throw new Error("invalid candidate ref");
  const line = (await git(["ls-remote", "origin", ref], { cwd })).trim();
  return line.split(/\s+/)[0] || null;
};

type MergeHealthInput = {
  cwd: string;
  run: WorkflowRun;
  workflow: string;
  candidate: MergeCandidate;
  candidateRef: string;
  target: string;
  policyDigest: string;
  reportsDigest: string | null;
  passed: boolean;
  at: () => Date;
  forge: Pick<ForgeAdapter, "latestRun">;
  initialRecords: RecordsSnapshot | null;
  readRecords(): Promise<RecordsSnapshot>;
  readPolicyDigest(): Promise<string | null>;
  readRevision: ReadRevision;
};

type Observation = ReturnType<typeof evaluateMergeTransition>;

const unavailable = (): Observation => ({
  verdict: "unavailable", basis: null, findings: ["required_control_unavailable"],
});
const changed = (reason: "basis_changed" | "candidate_superseded"): Observation => ({
  verdict: "re-evaluate", basis: null, findings: [reason],
});

/** Observe the host and the effective floor again before reporting. The result carries no merge authority. */
export async function observeHealthMerge(input: MergeHealthInput): Promise<Observation> {
  const { candidate, initialRecords, run, target, cwd } = input;
  if (!initialRecords || !run.default_branch || !input.reportsDigest || !input.policyDigest) return unavailable();
  try {
    const [candidateCommit, targetCommit] = await Promise.all([
      input.readRevision(input.candidateRef, cwd),
      input.readRevision("refs/heads/" + run.default_branch, cwd),
    ]);
    if (!candidateCommit || !targetCommit) return unavailable();
    if (candidateCommit !== candidate.tested_commit) return changed("candidate_superseded");
    if (targetCommit !== target) return changed("basis_changed");

    const [floor, records, policyDigest, currentRun] = await Promise.all([
      readHealthFloor(target, cwd), input.readRecords(), input.readPolicyDigest(),
      input.forge.latestRun(candidate.tested_commit, input.workflow),
    ]);
    if (!floor || !policyDigest || !currentRun || currentRun.repository !== run.repository ||
        currentRun.head !== run.head || currentRun.id !== run.id || currentRun.attempt !== run.attempt) return unavailable();

    const initialOverlay = readOverlay(initialRecords.files[overlayPath]);
    const overlay = readOverlay(records.files[overlayPath]);
    if (initialOverlay === "invalid" || overlay === "invalid") return unavailable();
    if ((initialOverlay && initialOverlay.floor_sha256 !== floor.sha256) ||
        (overlay && overlay.floor_sha256 !== floor.sha256)) return unavailable();

    // Candidate verification evaluates the reviewed Git floor. A tighter active overlay requires a fresh evaluation.
    const reviewedBasis = healthBasisDigest(floor.baseline.entries);
    const prior: MergeBasis = {
      candidate, target_commit: target, policy_digest: input.policyDigest, floor_digest: floor.sha256,
      records_tip: initialRecords.tip, health_basis_digest: reviewedBasis,
      waiver_expiries: {}, required_controls: { reports: input.reportsDigest },
    };
    const current: MergeBasis = {
      ...prior, policy_digest: policyDigest, records_tip: records.tip,
      health_basis_digest: healthBasisDigest(overlay?.entries ?? floor.baseline.entries),
    };
    const initialBasis = healthBasisDigest(initialOverlay?.entries ?? floor.baseline.entries);
    if (initialBasis !== reviewedBasis) return changed("basis_changed");
    return evaluateMergeTransition({ basis: prior, passed: input.passed }, current, input.at());
  } catch {
    return unavailable();
  }
}
