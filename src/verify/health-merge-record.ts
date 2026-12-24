import { git } from "../core/git.js";
import { healthBasisDigest, overlayPath, readOverlay } from "./health-tighten.js";
import { jcs, sha256 } from "../core/hash.js";
import { healthAreaDefinitions, requestedLevel } from "../policy/load.js";
import { autoTighten, stricterBaseline } from "./health-effective.js";
import type { Policy } from "../policy/index.js";
import { decisionRevision } from "./decisions.js";
import { resolveHealthOwners } from "./health.js";
import { readHealthFloor, recordedHealthDecisions } from "./health-record.js";
import { evaluateMergeTransition, type MergeBasis, type MergeCandidate } from "./health-transition.js";
import type { ForgeAdapter, WorkflowRun } from "./forge.js";
import type { RecordsSnapshot, RecordsStore } from "./records.js";
import type { Integration } from "./health-integration.js";
import { countsWithoutSignature } from "./person-present.js";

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
  policy: Policy;
  policyDigest: string;
  reportsDigest: string | null;
  passed: boolean;
  at: () => Date;
  forge: Pick<ForgeAdapter, "latestRun">;
  initialRecords: RecordsSnapshot | null;
  initialWaivers: Record<string, string> | null;
  readWaivers(at: Date): Promise<Record<string, string>>;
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
  if (!initialRecords || !input.initialWaivers || !run.default_branch || !input.reportsDigest || !input.policyDigest) return unavailable();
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

    // Decide the switch first: turned off explicitly, a left-over overlay is never parsed. With automatic limits on,
    // the candidate was judged by the stricter of floor and overlay, epoch by epoch. Without the key nothing changes.
    const automatic = autoTighten(input.policy);
    const off = input.policy.health?.auto_tighten === false;
    const initialOverlay = off ? null : readOverlay(initialRecords.files[overlayPath]);
    const overlay = off ? null : readOverlay(records.files[overlayPath]);
    if (initialOverlay === "invalid" || overlay === "invalid") return unavailable();
    if (!automatic && ((initialOverlay && initialOverlay.floor_sha256 !== floor.sha256) ||
        (overlay && overlay.floor_sha256 !== floor.sha256))) return unavailable();

    // Candidate verification evaluates the reviewed Git floor. A tighter active overlay requires a fresh evaluation.
    const judged = (item: typeof overlay) => healthBasisDigest(stricterBaseline(floor.baseline, item, input.policy).baseline.entries);
    const reviewedBasis = automatic ? judged(initialOverlay) : healthBasisDigest(floor.baseline.entries);
    const at = input.at();
    const waivers = await input.readWaivers(at);
    const prior: MergeBasis = {
      candidate, target_commit: target, policy_digest: input.policyDigest, floor_digest: floor.sha256,
      records_tip: initialRecords.tip, health_basis_digest: reviewedBasis,
      waiver_expiries: input.initialWaivers, required_controls: { reports: input.reportsDigest },
    };
    const current: MergeBasis = {
      ...prior, policy_digest: policyDigest, records_tip: records.tip,
      health_basis_digest: automatic ? judged(overlay) : overlay?.health_basis_digest ?? reviewedBasis,
      waiver_expiries: waivers,
    };
    // The stored digest binds both the limits and waiver expiries. Candidate verification uses the reviewed Git
    // floor and applies no candidate waiver, so an already active different basis also needs a fresh evaluation.
    if (!automatic && (initialOverlay?.health_basis_digest !== undefined && initialOverlay.health_basis_digest !== reviewedBasis ||
        [initialOverlay, overlay].some((item) => item && healthBasisDigest(item.entries) !== reviewedBasis))) {
      return changed("basis_changed");
    }
    return evaluateMergeTransition({ basis: prior, passed: input.passed }, current, at);
  } catch {
    return unavailable();
  }
}


/** Read active, candidate-bound waivers as inputs to detection. This does not apply a waiver to a candidate check. */
export async function readHealthMergeWaivers(input: {
  records: RecordsStore; policy: Policy; repository: string; candidate: MergeCandidate; target: string; at: Date;
  /** `policyDigestAt` of the target commit, for waivers answered through a grant. */
  policyDigest?: string | undefined;
  subject?: (pr: number) => Promise<{ author: string; committers: readonly string[] }>;
}): Promise<Record<string, string>> {
  const { records, policy, repository, candidate, target, at } = input;
  if (!records.readDecisions) return {};
  const areas = healthAreaDefinitions(policy);
  const revisions = { candidate: decisionRevision(candidate.tested_commit), target: decisionRevision(target) };
  const approvals = await Promise.all(candidate.member_work.map(async (work) => {
    const pr = Number(work.slice(3));
    const files = (await records.readDecisions!(pr)).files;
    const delegated = Object.entries(files).some(([name, raw]) => {
      if (!name.startsWith("observations/pr-" + pr + "/")) return false;
      try { return typeof JSON.parse(raw).data?.decision?.["x-delegation"] === "string"; } catch { return false; }
    });
    const subject = delegated && input.subject ? await input.subject(pr).catch(() => undefined) : undefined;
    return recordedHealthDecisions(files, repository, pr, subject ? {
      policyRevision: revisions.target, policyDigest: input.policyDigest, owners: policy.owners ?? [], author: subject.author,
      committers: subject.committers, bots: policy.bots ?? [],
    } : undefined, requestedLevel(policy));
  }));
  const entries: Array<[string, string]> = [];
  for (const { decision, account, record_key } of approvals.flat()) {
    const scope = decision.scope as { area?: string; indicator?: string } | undefined;
    if (decision.kind !== "waive" || decision.name !== "accept-health-regression" || !account || !scope?.area ||
        scope.indicator !== decision.target || decision.subject.base !== revisions.target ||
        decision.proof.policy_revision !== revisions.target || decision.subject.digest !== revisions.candidate ||
        !countsWithoutSignature(decision.proof.strength, policy.level) ||
        !decision.expiry || !(Date.parse(decision.expiry) > at.getTime())) continue;
    const indicator = policy.health?.indicators[decision.target];
    if (!indicator) continue;
    const owners = resolveHealthOwners(policy, areas.get(scope.area), indicator);
    if (!policy.owners?.some((owner) => owners.includes(owner.id) && owner.forge_accounts?.includes(account))) continue;
    entries.push([decision.id ?? record_key ?? sha256(jcs(decision)), decision.expiry]);
  }
  return Object.fromEntries(entries);
}

type IntegrationFact = NonNullable<Integration["fact"]>;

/** Read the entire first-parent suffix. A shallow or disconnected read cannot imply a clean inventory. */
export async function readHealthIntegrationInventory(
  cwd: string,
  anchor: string,
  head: string,
  observed: ReadonlyMap<string, IntegrationFact>,
): Promise<Integration[]> {
  const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
  if (!commitId.test(anchor) || !commitId.test(head)) throw new Error("invalid health integration inventory endpoints");
  const revisions = (await git(["rev-list", "--parents", "--first-parent", "--reverse", anchor + ".." + head], { cwd })).trim();
  let prior = anchor;
  const inventory: Integration[] = [];
  for (const line of revisions.split("\n").filter(Boolean)) {
    const [commit, firstParent] = line.trim().split(/\s+/);
    if (!commit || firstParent !== prior) throw new Error("cannot read contiguous first-parent history from the reviewed anchor");
    const fact = observed.get(commit);
    inventory.push({ commit, first_parent: firstParent, ...(fact ? { fact } : {}) });
    prior = commit;
  }
  if (prior !== head) throw new Error("health integration inventory does not reach the default-branch head");
  return inventory;
}
