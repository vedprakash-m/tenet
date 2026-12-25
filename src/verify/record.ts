import { defaultProtected } from "../policy/protected.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import picomatch from "picomatch";
import { parseDocument } from "yaml";
import { catFileBatch, git } from "../core/git.js";
import { jcs, sha256 } from "../core/hash.js";
import { message } from "../core/messages.js";
import { readinessCommitDigest, readinessHealthReceipt, type ObservedAreaHealth } from "../core/readiness-health.js";
import { signReceipt, type ReceiptKey } from "../core/sign.js";
import { loadKit, loadPolicy, loopStep, verifyLock, type Policy } from "../policy/index.js";
import { declaredTags, itemResults, parseAcceptance, weakening, type TestReport } from "../reports/index.js";
import { isHealthFormat, readHealthReport } from "../reports/health.js";
import { subject as gitSubject } from "../kernel/subjects.js";
import type { Finding, ProofCard } from "../types/generated.js";
import type { GateResult } from "../types/cp0050-local-types.js";
import { decodeBundle, mergeMatrix, parseBundledReport, refusedBundle, safeEntry,
  type BundleData, type CheckEntry, type ParsedSpecification, type Subject, type VerificationBundle, type VerifyDeps } from "./bundle.js";
import { renderCard, SummaryOverflow } from "./card.js";
import { APPROVE_DEFINITION, definitionAwaitingApproval, definitionChoices, type DefinitionAwaitingApproval } from "./approval.js";
import { expressGrant, readExpressChange, type ExpressChange } from "./express.js";
import { applyHealthDecisions, collectHealth, healthCard, healthObservations, healthSupervisionSubject, healthTighteningObservations, laneHealthChecks, readHealthFloor, recordedHealthDecisions } from "./health-record.js";
import { autoTighten, evidenceComplete, readAutomaticLimits } from "./health-effective.js";
import { keepHealthBaseline, overlayPath, type KeepBaselineResult, type Observation } from "./health-tighten.js";
import { observeHealthMerge, readHealthIntegrationInventory, readHealthMergeWaivers, remoteCandidateRevision } from "./health-merge-record.js";
import { anchorRequest, anchorTarget, readIntegrationAnchor } from "./health-anchor.js";
import { replayIntegrations, type Integration } from "./health-integration.js";
import { evaluateAreaReadiness, healthAdmission, healthHoldsLane, type Lane } from "./health-readiness.js";
import { readHealthAdmissionScope } from "./health-admission.js";
import { defaultHealthWaiverExpiry, healthCounters, type HealthObservation } from "./health-governance.js";
import { enforceHealthScope, resolveHealthOwners } from "./health.js";
import { ruleMode } from "../policy/modes.js";
import { requestedLevel } from "../policy/load.js";
import { policyDigestAt } from "./policy-digest.js";
import { matchesWorkflow, type Conclusion, type ForgeAdapter, type PullRequest, type WorkflowRun } from "./forge.js";
import { decisionRecordFilter, decisionRevision, makeRequest, renderRequest, sameLogin, type DecisionPresentation, type DecisionProof, type DecisionRequestInput } from "./decisions.js";
import { evidenceRef, keepEvidence } from "./evidence.js";
import { pinnedPasses, readCareful, type Careful } from "./outcomes.js";
import { keepRecord, recordsRef, reportRecorderStorageError, retainDecisionPresentation, retainDecisionRequest, type RecordEntry, type RecordsSnapshot, type RecordsStore } from "./records.js";
import { recordCandidate, validCandidateId } from "./attest.js";
import { countsWithoutSignature } from "./person-present.js";
import { assureGate, keepHoldoutObservation } from "./assure-readiness.js";
import { approvalsOwed } from "./approvals-by-risk.js";
import { basisDigest, stillCurrent, type Basis } from "./settle.js";
import { campaignRecord, campaignRequestEligible, campaignRequestPending, campaignTargetLevel } from "./campaign-record.js";
import { mergedPromiseObservations, type PromiseRecord } from "./promise-records.js";
import { mutationCardEntry, mutationReport, type MutationRaw } from "./mutation-evidence.js";
import { mergeGroupBase, mergeGroupWork, MergeGroupRefusal } from "./merge-group.js";

export type VerifyEvent =
  | {
    kind: "workflow_run";
    repository: string;
    run: WorkflowRun;
    pulls?: number[];
    base?: string;
    policyBase?: string;
  }
  | { kind: "edited"; repository: string; number: number;
    /** The delivery that asked to evaluate the same head again; its result is kept beside the earlier one. */
    recheck?: string };
type UnmergedClose = { kind: "pull_request"; action: "closed"; merged: false; repository: string; number: number };
export type CardResult = { card: ProofCard; conclusion: Conclusion; wrote: boolean };
type Evaluation = CardResult & {
  work: string;
  run: WorkflowRun | null;
  rules: ProofCard["rules"];
  level: Policy["level"];
  candidate: {
    id: string;
    repository: string;
    revision: string;
    target: string;
    member_work: string[];
    stale: boolean;
  } | null;
  healthRequests?: GateDecisionHandoff[];
  /** What must still hold when a passing result is published, when answers can change it. */
  basis?: Basis;
  healthObservations?: HealthObservation[];
  healthDecisionKey?: string;
  /** Set only when the project asks for approvals: a signed receipt for other approvals is a new one. */
  approvalsKey?: string;
  healthSupervision?: ReturnType<typeof healthSupervisionSubject>;
  /** CP-0062: the reviewed floor and observations a default-branch run may tighten the baseline with. */
  healthTightening?: {
    floor: NonNullable<Awaited<ReturnType<typeof readHealthFloor>>>;
    main_commit: string;
    observations: Record<string, Observation>;
    protected_tip: boolean;
    policy_resolved: boolean;
    complete: boolean;
    waived: boolean;
  };
  healthBaseline?: KeepBaselineResult;
  healthMergeObservation?: { text: string; requiredControlUnavailable: boolean };
  healthIntegration?: { areas: string[]; enforced: boolean; fact?: NonNullable<Integration["fact"]> };
  readinessHealth?: {
    policyDigest: string;
    workflow: string;
    local: Record<string, ObservedAreaHealth>;
    replayRequired: boolean;
    replayed?: Record<string, { state: ObservedAreaHealth }>;
    signed?: boolean;
  };
  healthAdmission?: { lane: Lane; areas: string[]; issues: string[] };
  outcome?: Omit<NonNullable<RecordEntry["outcome"]>, "signed">;
  promiseObservations?: PromiseRecord[];
};
type Subjects = { cwd: string; stale: boolean; close(): Promise<void> };
export type RecordOptions = {
  cwd: string;
  forge: ForgeAdapter;
  records: RecordsStore;
  now: () => Date;
  render(model: ProofCard, limit?: number): string;
  checkout?: (tested: VerificationBundle["tested"], checkout: { cwd: string; number?: number }) => Promise<Subjects>;
  policyBlob?: (base: string, cwd: string) => Promise<string>;
  version: string;
  previousBase?: (base: string, cwd: string) => Promise<string>;
  waitForRetry?: () => Promise<unknown>;
  decisionHandoff?: (card: ProofCard) => Promise<GateDecisionHandoff | null>;
  currentCandidateRevision?: (ref: string, cwd: string) => Promise<string | null>;
  signingKey?: ReceiptKey;
  healthIntegrationAnchor?: { commit: string; seq: number };
  healthIntegrationVerifyKey?: ReceiptKey;
  evidence?: RecordsStore;
  publishCheck?: boolean;
  workflow?: string;
  producerSource?: "ci" | "local";
};

const emptySubject: Subject = { blessed: false, requirements: [], protected: [], workflow_changed: false, blessings_changed: [] };
const noTests = { expected: 0, passed: 0, failed: 0, skipped: 0, not_run: 0 };
const rules = ["tests-not-weakened", "protected-surfaces", "acceptance-passed", "citations-valid", "budget"] as const;
export type GateOutcome = {
  conclusion: Conclusion;
  badge: ProofCard["badge"];
  degraded: string[];
};

type GateConclusionInput = Pick<GateResult, "verdict" | "disposition">;

export function gateConclusion(gate: GateConclusionInput, level: Policy["level"]): GateOutcome {
  const blocked = gate.disposition === "blocks";
  const advisory = gate.disposition === "advises";
  const conclusion: Conclusion = blocked
    ? "failure"
    : advisory
      ? "neutral"
      : "success";
  const badge: ProofCard["badge"] =
    conclusion === "success" && (level === "verify" || level === "assure")
      ? "verified-on-ci"
      : "advisory";
  return {
    conclusion,
    badge,
    degraded: [],
  };
}

export function evaluationId(input: {
  repository: string; work: string; tested_commit: string; base: string; acceptance_digest: string;
  implemented: Array<{ id: string; blessed_digest: string }>; policy_blob: string; tenet_version: string;
}): string {
  return sha256(jcs(input)).slice(0, 16);
}

function commit(value: string): string {
  if (!/^[0-9a-f]{40,64}$/.test(value)) throw new Error("invalid tested revision");
  return value;
}

async function checkoutTested(tested: VerificationBundle["tested"], options: { cwd: string; number?: number }): Promise<Subjects> {
  const cwd = options.cwd;
  const oid = commit(tested.commit);
  const args = ["fetch", "--no-tags", "--filter=blob:none", "origin"];
  let stale = false;
  if (options.number !== undefined) {
    const head = `refs/pull/${options.number}/head`;
    const merge = `refs/pull/${options.number}/merge`;
    try {
      await git([...args, head, merge], { cwd });
      const refs = await git(["ls-remote", "origin", merge], { cwd });
      stale = tested.kind === "merge-candidate" && refs.split(/\s+/)[0] !== oid;
    } catch {
      await git([...args, head], { cwd });
      stale = tested.kind === "merge-candidate";
    }
  }
  const base = commit(tested.base);
  for (const ref of [oid, base]) {
    try { await git(["cat-file", "-e", `${ref}^{commit}`], { cwd }); }
    catch { await git([...args, ref], { cwd }); }
  }
  if ((await git(["rev-parse", "--is-shallow-repository"], { cwd })).trim() === "true") {
    try {
      await git(["merge-base", base, oid], { cwd });
    } catch (error) {
      if (!(error instanceof Error) || Reflect.get(error, "code") !== 1) throw error;
      // Fetching a parent object alone does not remove the shallow boundary.
      await git(["fetch", "--unshallow", "--no-tags", "--no-write-fetch-head", "--filter=blob:none", "origin", oid, base], { cwd });
    }
  }
  const root = await mkdtemp(path.join(tmpdir(), "tenet-tested-"));
  const worktree = path.join(root, "tree");
  const noHooks = ["-c", `core.hooksPath=${path.join(root, "no-hooks")}`];
  const close = async () => {
    await git([...noHooks, "worktree", "remove", "--force", worktree], { cwd }).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  };
  try { await git([...noHooks, "worktree", "add", "--detach", worktree, oid], { cwd }); }
  catch (error) { await close(); throw error; }
  return { cwd: worktree, stale, close };
}

async function verifiedBundles(data: BundleData[], run: WorkflowRun, base: string, workflow: string, forge: ForgeAdapter): Promise<BundleData[]> {
  const shards = new Set<string>();
  const parsed = data.map((entry) => ({ entry, decoded: decodeBundle(entry.files) }));
  // The latest attempt that left a bundle for each shard, which need not be the run's last attempt.
  const newest = new Map<string, number>();
  for (const { decoded: { bundle: { run: { job, index, attempt } } } } of parsed) {
    newest.set(`${job}/${index}`, Math.max(attempt, newest.get(`${job}/${index}`) ?? 0));
  }
  const accepted: BundleData[] = [];
  for (const { entry, decoded } of parsed) {
    const parsed = decoded;
    const bundle = parsed.bundle;
    const shard = `${bundle.run.job}/${bundle.run.index}`;
    const candidateMetadata = ["x-candidate-id", "x-candidate-ref", "x-member-work"]
      .some((key) => Reflect.get(bundle, key) !== undefined);
    const fixedCandidate = typeof Reflect.get(bundle, "x-candidate-id") === "string";
    if (bundle["x-repository"] !== run.repository || bundle.run.id !== run.id || bundle.run.attempt > run.attempt ||
        !matchesWorkflow(run, workflow) || bundle.run.workflow !== run.workflow || bundle.tested.head !== run.head ||
        candidateMetadata && bundle.tested.kind !== "merge-candidate" ||
        (bundle.tested.kind === "head" || fixedCandidate) && bundle.tested.commit !== run.head ||
        bundle.tested.base !== base) {
      throw new Error("bundle provenance or shard differs");
    }
    commit(bundle.tested.commit);
    if (bundle.tested.kind === "head" && bundle.tested.commit !== bundle.tested.head) throw new Error("tested head differs");
    if (bundle.run.attempt < run.attempt) {
      const reran = await forge.jobReran?.(run, bundle.run, entry.artifact_created_at);
      if (reran === null || reran === undefined) throw new Error("bundle job rerun cannot be proven");
      if (reran) {
        if (bundle.run.attempt < newest.get(shard)!) continue;
        throw new Error("bundle job ran again after its attempt");
      }
    }
    if (shards.has(shard)) throw new Error("bundle provenance or shard differs");
    shards.add(shard);
    accepted.push(parsed);
  }
  return accepted.sort((a, b) => a.bundle.run.job.localeCompare(b.bundle.run.job) || a.bundle.run.index - b.bundle.run.index);
}

async function readEvidence(bundles: BundleData[], policy: Policy, proposed?: Policy["checks"]) {
  const configured = Object.entries(policy.checks ?? {});
  const hasMutation = configured.some(([, check]) => check.report === "mutation");
  const mutationOnly = hasMutation && !configured.some(([, check]) =>
    ["junit", "ctrf", "go-test-json", "jest-json", "none"].includes(check.report)) &&
    !bundles.some(({ bundle }) => bundle.checks.some((check) => check["x-proposed"] &&
      ["junit", "ctrf", "go-test-json", "jest-json", "none"].includes(check["x-report-kind"] ?? proposed?.[check.name]?.report ?? "")));
  const sealedDirty = bundles.some(({ bundle }) => bundle.checks.some((check) =>
    check.outcome === "inconclusive" || Reflect.get(check, "x-sealed-dirty") === true));
  if (sealedDirty) {
    return {
      report: mergeMatrix([]),
      missing: true,
      malformed: false,
      checkFailedAfterPass: false,
      timedOut: false,
      sealedDirty: true,
      mutations: [], mutationDiagnostics: [], mutationOnly,
    };
  }
  const reports: TestReport[] = [];
  let missing = false;
  let malformed = false;
  let checkFailedAfterPass = false;
  let timedOut = false;
  const seen = new Set<string>();
  const mutations: MutationRaw[] = [];
  const mutationDiagnostics: Array<{ check: string; diagnostic: string }> = [];
  for (const { bundle, files } of bundles) {
    let count = 0;
    for (const check of bundle.checks) {
      seen.add(check.name);
      const pinned = policy.checks?.[check.name];
      const format = pinned?.report ?? (check["x-proposed"] ? proposed?.[check.name]?.report : undefined);
      if (check["x-proposed"] && pinned || !format ||
          check["x-report-kind"] !== undefined && check["x-report-kind"] !== format) {
        throw new Error("check is not in target policy or the proposed settings");
      }
      if (format === "mutation") {
        const bytes = files.get(check.report);
        if (check.outcome === "timeout" && bytes) mutationDiagnostics.push({ check: check.name, diagnostic: "mutation check timed out" });
        const admitted = mutationReport(bytes, check.name);
        if ("diagnostic" in admitted) {
          mutationDiagnostics.push({ check: check.name, diagnostic: admitted.diagnostic });
        } else {
          const dimension = (pinned ?? proposed?.[check.name])?.dimension;
          if (dimension) {
            if (mutations.some((entry) => entry.check === check.name)) {
              mutationDiagnostics.push({ check: check.name, diagnostic: "duplicate mutation report" });
            } else {
              mutations.push({ check: check.name, dimension, digest: "sha256:" + sha256(bytes!), ...admitted });
            }
          } else mutationDiagnostics.push({ check: check.name, diagnostic: "mutation check has no dimension" });
        }
        continue;
      }
      if (isHealthFormat(format)) {
        const bytes = files.get(check.report);
        if (bytes) {
          // Admission failures stay with the health indicator so optional reports remain advisory.
          try { count += readHealthReport(format, bytes).rawItems; } catch { /* evaluated by the ratchet */ }
          if (count > 20_000) throw new Error("bundle exceeds 20,000 report items");
        }
        continue;
      }
      if (check.outcome === "timeout") timedOut = true;
      if (format === "none") continue;
      const contents = files.get(check.report);
      if (!contents) { missing = true; continue; }
      try {
        const report = await parseBundledReport(format, contents, policy.specs.id_prefix);
        count += report.cases.length;
        if (count > 20_000) throw new Error("bundle exceeds 20,000 cases");
        reports.push(report);
        const passing = report.cases.some((item) => item.status === "pass") &&
          !report.cases.some((item) => item.status === "fail" || item.status === "error");
        if (passing && (check.exit_code !== null && check.exit_code !== 0 || report.teardown_failed)) checkFailedAfterPass = true;
      } catch (error) {
        if (error instanceof Error && /nesting exceeds|exceeds 20,000/.test(error.message)) throw error;
        malformed = true;
      }
    }
  }
  for (const [name, check] of configured) {
    if (check.report === "mutation" && !seen.has(name)) mutationDiagnostics.push({ check: name, diagnostic: "TN-REPORT-MISSING" });
  }
  missing ||= configured.some(([name, check]) => !isHealthFormat(check.report) && check.report !== "mutation" && !seen.has(name));
  const report = mergeMatrix(missing || malformed || timedOut ? [] : reports);
  const onlyMutation = mutationOnly && !reports.length && !missing && !malformed;
  return {
    report: onlyMutation ? { ...report, inconclusive: false } : report,
    missing,
    malformed,
    checkFailedAfterPass,
    timedOut,
    sealedDirty: false,
    mutations, mutationDiagnostics, mutationOnly: onlyMutation,
  };
}

type Evidence = Awaited<ReturnType<typeof readEvidence>>;
const noEvidence = (): Evidence => ({
  report: mergeMatrix([]), missing: true, malformed: false, checkFailedAfterPass: false,
  timedOut: false, sealedDirty: false, mutations: [], mutationDiagnostics: [], mutationOnly: false,
});

function fields(input: unknown): Record<string, unknown> {
  return input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
}

function parseCandidateAcceptance(bodies: string[]) {
  const parsed = bodies.map((body) => parseAcceptance(body));
  const implemented = [...new Set(parsed.flatMap((entry) =>
    Reflect.get(entry, "implements") as string[]))];
  const items = parsed.flatMap((entry) => entry.items)
    .sort((left, right) => {
      const id = left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
      return id || (left.text < right.text ? -1 : left.text > right.text ? 1 : 0);
    });
  const problems = parsed.flatMap((entry) => entry.problems);
  for (const entry of parsed) {
    if (entry.items.length === 0) {
      const [missing] = parseAcceptance("## Acceptance\n- Acceptance item needs an ID").problems;
      if (missing) problems.push(missing);
    }
  }
  return {
    implements: implemented,
    items,
    digest: sha256(jcs({
      implements: [...implemented].sort(),
      items: items.map(({ id, text }) => ({ id, text: text.replace(/\s+/g, " ") })),
    })),
    problems,
  };
}

async function specifications(
  base: string, tested: string, policy: Policy, cwd: string, deps: VerifyDeps,
): Promise<Pick<Subject, "blessed" | "requirements" | "blessings_changed">> {
  const parse = deps.parseDoc;
  const digest = deps.sectionDigest;
  if (!parse || !digest) return { blessed: false, requirements: [], blessings_changed: [] };
  const parseOptions = { prefix: policy.specs.id_prefix };
  type Snapshot = {
    docs: Map<string, ParsedSpecification>;
    copies: Map<string, Buffer>;
  };
  async function read(ref: string): Promise<Snapshot> {
    // Specifications live under the records folder; copies elsewhere (starter
    // projects, templates, fixtures) are not this project's requirements.
    const records = policy.paths.records.replaceAll("\\", "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
    const scope = records === "" || records === "." ? [] : ["--", records];
    const all = (await git(["ls-tree", "-r", "--name-only", "-z", ref], { cwd })).split("\0").filter(Boolean);
    const names = (await git(["ls-tree", "-r", "--name-only", "-z", ref, ...scope], { cwd }))
      .split("\0").filter((name) => name.endsWith(".md"));
    const blobs = await catFileBatch(ref, names, { cwd });
    const docs = new Map<string, ParsedSpecification>();
    const tracked = new Set(all);
    const copies = new Set<string>();
    for (const [filename, content] of blobs) {
      const doc = parse?.(filename, content.toString("utf8"), parseOptions);
      if (!doc || !fields(doc.front?.tenet).spec) continue;
      docs.set(filename, doc);
      for (const section of doc.sections) {
        if (section.state === "blessed" && section.blessed_copy) {
          try {
            const copy = safeEntry(section.blessed_copy);
            if (tracked.has(copy)) copies.add(copy);
          } catch { /* invalid blessed copy path */ }
        }
      }
    }
    return { docs, copies: await catFileBatch(ref, [...copies], { cwd }) };
  }

  const [before, after] = await Promise.all([read(base), read(tested)]);
  const requirements = new Map<string, Subject["requirements"][number]>();
  const blessings: Subject["blessings_changed"] = [];
  let blessed = false;
  for (const snapshot of [before, after]) {
    for (const [filename, doc] of snapshot.docs) {
      const sectionMetadata = fields(doc.front?.sections);
      for (const section of doc.sections) {
        if (section.state !== "blessed" || !section.blessed_copy || !section.blessed_digest) continue;
        const bytes = snapshot.copies.get(section.blessed_copy);
        if (!bytes || digest(bytes.toString("utf8")).replace(/^sha256:/, "") !==
          section.blessed_digest.replace(/^sha256:/, "")) continue;
        if (snapshot === after) blessed = true;
        const metadata = fields(sectionMetadata[section.slug]);
        const recorded = metadata.recorded === "forge" || metadata.recorded === "signed" ? metadata.recorded : "self";
        const copy = parse(filename, bytes.toString("utf8"), parseOptions);
        for (const parsed of copy.sections) {
          for (const item of parsed.requirements) {
            requirements.set(item.id, {
              id: item.id, excerpt: item.text, state: "blessed", recorded, flags: section.flags,
              blessed_digest: section.blessed_digest,
            });
          }
        }
        if (snapshot === after && typeof metadata.blessed_by === "string") {
          const previous = fields(fields(before.docs.get(filename)?.front?.sections)[section.slug]);
          if (previous.blessed_digest !== section.blessed_digest || previous.blessed_by !== metadata.blessed_by ||
            previous.blessed_at !== metadata.blessed_at || previous.recorded !== metadata.recorded) {
            const author = await git(["log", "-1", "--format=%an", tested, "--", filename], { cwd });
            const docId = fields(doc.front?.tenet).doc;
            blessings.push({ doc: typeof docId === "string" ? docId : filename, section: section.slug, blessed_by: metadata.blessed_by, commit_author: author.trim() });
          }
        }
      }
    }
  }
  return { blessed, requirements: [...requirements.values()], blessings_changed: blessings };
}

async function firstSetupPaths(tested: VerificationBundle["tested"], cwd: string): Promise<Set<string>> {
  const basePolicy = await git(["ls-tree", "--name-only", tested.base, "--", "tenet.yaml"], { cwd });
  if (basePolicy.trim()) return new Set();
  const headPaths = (await git(["ls-tree", "-r", "--name-only", tested.commit, "--", "tenet.yaml", ".tenet/manifest.json"], { cwd })).split("\n");
  if (!headPaths.includes("tenet.yaml") || !headPaths.includes(".tenet/manifest.json")) return new Set();
  const text = await git(["show", `${tested.commit}:.tenet/manifest.json`], { cwd });
  let value: unknown;
  try { value = JSON.parse(text); } catch { return new Set(); }
  if (!value || typeof value !== "object" || Reflect.get(value, "schema_version") !== 1) return new Set();
  const paths = new Set<string>();
  for (const key of ["created", "blocks", "keys"]) {
    const entries: unknown = Reflect.get(value, key);
    if (!Array.isArray(entries)) return new Set();
    for (const entry of entries) {
      if (!entry || typeof entry !== "object" || typeof entry.path !== "string") return new Set();
      paths.add(entry.path);
    }
  }
  return paths;
}

export async function changedSurfaces(tested: VerificationBundle["tested"], policy: Policy, cwd: string): Promise<Pick<Subject, "protected" | "workflow_changed"> & { firstSetup: boolean }> {
  const workflow = policy.ci?.test_workflow;
  const files = (await git(["diff", "--name-only", "--no-renames", "-z", tested.base, tested.commit], { cwd })).split("\0").filter(Boolean);
  const workflowFiles = [".github/workflows/tenet-tests.yml", ".github/workflows/tenet.yml"];
  if (workflow?.endsWith(".yml") || workflow?.endsWith(".yaml")) workflowFiles.push(workflow.startsWith(".github/") ? workflow : `.github/workflows/${workflow}`);
  if (workflow && !workflow.endsWith(".yml") && !workflow.endsWith(".yaml")) {
    const paths = files.filter((file) => /^\.github\/workflows\/.+\.ya?ml$/.test(file));
    const snapshots = paths.length ? await Promise.all([tested.base, tested.commit].map(async (ref) => {
      // An added or removed workflow exists in only one of the two trees.
      const entries = await git(["ls-tree", "-r", "--name-only", "-z", ref, "--", ".github/workflows"], { cwd });
      const present = new Set(entries.split("\0"));
      return catFileBatch(ref, paths.filter((path) => present.has(path)), { cwd });
    })) : [];
    for (const snapshot of snapshots) {
      for (const [filename, bytes] of snapshot) {
        if (bytes.length > 1024 * 1024) continue;
        const yaml = parseDocument(bytes.toString("utf8"));
        if (!yaml.errors.length && yaml.get("name") === workflow) workflowFiles.push(filename);
      }
    }
  }
  const protectedMatchers = [...new Set([...defaultProtected, ...workflowFiles, ...(policy.protect ?? [])])].map((glob) => picomatch(glob, { dot: true }));
  const protectedFiles = files.filter((file) => protectedMatchers.some((matches) => matches(file)));
  const setupPaths = protectedFiles.length ? await firstSetupPaths(tested, cwd) : new Set<string>();
  const protectedChanges = protectedFiles.filter((file) => !setupPaths.has(file)).sort();
  return {
    protected: protectedChanges,
    workflow_changed: protectedChanges.some((file) => workflowFiles.includes(file) && file !== ".github/workflows/tenet.yml"),
    firstSetup: protectedChanges.length < protectedFiles.length,
  };
}

function checkReasons(card: ProofCard, findings: Finding[], acceptanceProblems: string[], unavailable: boolean): ProofCard["rules"] {
  const failed = card.items.find((item) => item.result !== "passed");
  const acceptance = acceptanceProblems[0] ?? (!card.items.length ? "no acceptance items" :
    failed && (failed.result === "not-run" && card.tests.report !== "ok" ? `${failed.id} not run (report ${card.tests.report})` :
      failed.result === "not-run" && failed.tests.passed > 0 ? `${failed.id} coverage not confirmed` : `${failed.id} is ${failed.result}`));
  const reasons = [
    card.weakening.by[0] && `${card.weakening.by[0].finding} in ${card.weakening.by[0].file}`,
    card.protected.length ? `protected files modified: ${card.protected.join(", ")}` : undefined,
    unavailable ? undefined : acceptance,
    findings.find((finding) => finding.rule === "citations-valid" && finding.code !== "TN-POLICY-ALPHA0-CAP")?.message,
    findings.find((finding) => finding.rule === "budget" && finding.code !== "TN-POLICY-ALPHA0-CAP")?.message,
  ];
  return rules.map((rule, index) => ({ rule, mode: "advise", would_block: Boolean(reasons[index]), reason: reasons[index] ?? "" }));
}

function whyFor(card: ProofCard, host: string[], notes: string[] = []): ProofCard["why"] {
  return [
    ...(card.items.some((item) => item.result === "passed" && item.authorship === "written-here")
      ? [{ text: "tests written in this change require reviewer judgment", class: "judge" as const }] : []),
    ...card.weakening.not_checked.map((language) => ({ text: `${language} files not checked for test weakening`, class: "not-tenet" as const })),
    ...notes.map((text) => ({ text, class: "host" as const })),
    ...host.map((text) => ({ text, class: "host" as const })),
  ];
}

async function policyFor(base: string, deps: VerifyDeps, options: RecordOptions): Promise<{
  policy: Policy; ref: string; warning?: string; requiredLevel?: Policy["level"];
}> {
  const load = deps.policy ?? (async (ref, cwd) => {
    try { await git(["cat-file", "-e", `${ref}^{commit}`], { cwd }); }
    catch { await git(["fetch", "--no-tags", "--filter=blob:none", "origin", commit(ref)], { cwd }); }
    return loadPolicy({ ref, cwd });
  });
  const lock = deps.verifyLock ?? (async (ref, cwd) => { await verifyLock({ ref, cwd }); });
  const read = async (ref: string) => { const policy = await load(ref, options.cwd); await lock(ref, options.cwd); return policy; };
  let targetLevel: Policy["level"] | undefined;
  try {
    const policy = await load(base, options.cwd);
    targetLevel = policy.level;
    await lock(base, options.cwd);
    return { policy, ref: base };
  }
  catch (error) {
    let previous: string;
    try {
      previous = await (options.previousBase ?? (async (ref, cwd) =>
        (await git(["rev-parse", `${ref}^`], { cwd })).trim()))(base, options.cwd);
    } catch (fallbackError) {
      throw Object.assign(fallbackError instanceof Error ? fallbackError : new Error(String(fallbackError)), {
        policyLevel: targetLevel,
      });
    }
    if (!previous) throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
      policyLevel: targetLevel,
    });
    try {
      return {
        policy: await read(previous),
        ref: previous,
        warning: "policy failed to load at head; using previous policy from base (tenet.yaml)",
        ...(targetLevel ? { requiredLevel: targetLevel } : {}),
      };
    } catch (fallbackError) {
      throw Object.assign(fallbackError instanceof Error ? fallbackError : new Error(String(fallbackError)), {
        policyLevel: targetLevel,
      });
    }
  }
}

function proposedCheck(check: CheckEntry): boolean { return check["x-proposed"] === true; }

export function protectedDefaultBranchTip(run: WorkflowRun | null, policyBase: string | undefined, tested: string): boolean {
  return !!run?.branch && !!run.default_branch && run.branch === run.default_branch &&
    run.head === tested && run.head === policyBase;
}

function signedEvidenceLevel(level: Policy["level"]): boolean {
  return level === "verify" || level === "assure";
}

function readOnlyStore(store: RecordsStore): RecordsStore {
  return { read: (paths) => store.read(paths), write: async () => false };
}

async function definitionApprovals(options: RecordOptions, pr: number, repository: string):
  Promise<(work: string, definition: string, criteria: string) => boolean> {
  const stored = await options.records.readDecisions?.(pr).catch(() => undefined);
  const active = decisionRecordFilter(Object.entries(stored?.files ?? {}), repository);
  const decisions = Object.entries(stored?.files ?? {}).flatMap(([name, value]) => {
    if (!name.startsWith(`observations/pr-${pr}/`)) return [];
    try {
      const entry = JSON.parse(value) as { data?: { repository?: string; decision?: Record<string, unknown> | null;
        candidate?: Record<string, unknown> } };
      return entry.data?.repository === repository && active(name, entry.data) ?
        [entry.data.candidate ?? entry.data.decision] : [];
    } catch { return []; }
  });
  return (work, definition, criteria) => {
    const matching = decisions.filter((decision) => decision?.name === "approve-definition" && decision.target === work &&
      (decision.subject as { digest?: unknown } | undefined)?.digest === definition && decision["x-criteria-digest"] === criteria);
    return matching.length > 0 && matching.every((decision) => decision?.kind === "approve");
  };
}

async function pullHealthAdmission(pr: PullRequest, health: Awaited<ReturnType<typeof collectHealth>>, policy: Policy,
  level: Policy["level"], event: VerifyEvent, options: RecordOptions, readPolicy: (ref: string) => Promise<Policy>,
  campaign?: Awaited<ReturnType<typeof campaignRecord>>):
  Promise<{ hold?: Evaluation["healthAdmission"]; advice?: string } | undefined> {
  const block = policy.health?.integration_anchor;
  const verifyKey = options.healthIntegrationVerifyKey ?? options.signingKey;
  if (pr.mergedAt || !pr.createdAt || !block || !signedEvidenceLevel(level) || ruleMode(policy, "health-ratchet") !== "enforce" ||
      !options.evidence || !verifyKey) return undefined;
  try {
    const [reviewed, scope] = await Promise.all([
      readIntegrationAnchor({ cwd: options.cwd, head: pr.base, repository: event.repository, default_branch: block.default_branch,
        forge: options.forge, records: options.records, evidence: options.evidence, verifyKey, now: options.now(),
        policy: readPolicy }),
      definitionApprovals(options, pr.number, event.repository).then((approved) =>
        readHealthAdmissionScope(options.cwd, pr.base, pr.head, policy.paths?.records ?? "tenet", health.areas,
          (work, definition, criteria) => campaign?.child === work && campaign.inheritance.inherited ||
            approved(work, definition, criteria))),
    ]);
    if (!reviewed.anchor) return { advice: `integration readiness: unknown · ${reviewed.reason ?? "the reviewed anchor is unavailable"}` };
    if (!scope.lane || !scope.areas.length) return undefined;
    const at = options.now();
    const inventory = await readHealthIntegrationInventory(options.cwd, reviewed.anchor.commit, pr.base, new Map());
    const replay = await replayIntegrations({ repository: event.repository, default_branch: block.default_branch,
      anchor: reviewed.anchor, inventory, records: readOnlyStore(options.records), evidence: readOnlyStore(options.evidence),
      verifyKey, now: at });
    const readiness = evaluateAreaReadiness(Object.fromEntries([...health.areas.keys()].map((area) => [area, "ready" as const])), replay.issues, at);
    const held = healthAdmission({ readiness: readiness.areas, issues: replay.issues, areas: scope.areas,
      opened: pr.createdAt, at, lane: scope.lane, enforced: true, integrations: replay.integrations });
    return held ? { hold: { lane: scope.lane, ...held } } : undefined;
  } catch {
    return { advice: "integration readiness: unknown · the reviewed anchor or integration records could not be read" };
  }
}

export class StaleRecorderDelivery extends Error {
  readonly finding: Finding;

  constructor(run: WorkflowRun) {
    const code = "TN-RECORD-STALE-DELIVERY";
    const diagnostic = message(code, { run_id: run.id, head: run.head });
    super(diagnostic.message);
    this.finding = { code, severity: "warning", rule: null, file: null, line: null, ...diagnostic };
  }
}

export async function record(event: VerifyEvent, deps: VerifyDeps, options: RecordOptions): Promise<CardResult> {
  const results = await recordAll(event, deps, options);
  const first = results[0];
  if (!first && event.kind === "workflow_run" && event.pulls?.length) throw new StaleRecorderDelivery(event.run);
  if (!first) throw new Error("no matching change");
  return {
    ...first,
    wrote: results.every((result) => result.wrote),
    conclusion: results.some((result) => result.conclusion === "failure") ? "failure" :
      results.some((result) => result.conclusion === "neutral") ? "neutral" : "success",
  };
}

export async function recordAll(event: VerifyEvent | UnmergedClose, deps: VerifyDeps, options: RecordOptions,
  attempt = 0): Promise<CardResult[]> {
  if (event.kind === "pull_request") return [];
  const mergeGroup = event.kind === "workflow_run" && event.run.event === "merge_group";
  if (event.kind === "workflow_run" && !mergeGroup && !event.base && !event.policyBase && !event.pulls?.length) {
    event = {
      ...event,
      policyBase: commit((await git(["rev-parse", "HEAD^{commit}"], { cwd: options.cwd })).trim()),
    };
  }
  const { forge } = options;
  const prs = mergeGroup ? [] : event.kind === "edited" ? [await forge.getPullRequest(event.number)] : event.pulls?.length
    ? await Promise.all([...new Set(event.pulls)].map((number) => forge.getPullRequest(number)))
    : await forge.findPullRequests(event.run.head);
  const candidates: Array<PullRequest | undefined> = mergeGroup ? [undefined] : event.kind === "edited" ? prs : prs.filter((pr) =>
    pr.head === event.run.head || pr.mergeCommit === event.run.head);
  candidates.sort((a, b) => (a?.number ?? 0) - (b?.number ?? 0));
  if (candidates.length === 0 && event.kind === "workflow_run" && !prs.length) candidates.push(undefined);
  const results: Evaluation[] = [];
  for (const pr of candidates) results.push(await evaluate(event, pr, deps, options));
  if (!results.length) return [];
  // Which request for a result this is: a result evaluated again is kept beside the earlier one.
  const delivery = event.kind === "workflow_run" ? `${event.run.id}-${event.run.attempt}` : event.recheck ?? "edited";
  const initial = summaries(results, options);
  let lost = false;
  let decisionDegraded = false;
  let evidenceDegraded = false;
  for (const result of results) {
    const { card, run } = result;
    if (!run) continue;
    let evidenceKept = true;
    let candidateKept = true;
    let signedKept = false;
    if (options.decisionHandoff && result.work.startsWith("pr-")) {
      const handoff = await options.decisionHandoff(card);
      if (handoff?.gate.next.action === "request-decision") {
        const valid = handoff.request?.repository === event.repository && handoff.request.work === result.work &&
          handoff.request.evaluation_id === card.evaluation_id && handoff.commit === card.tested.head;
        const shown = valid ? await presentGateDecision({ ...handoff, store: options.records,
          ...(options.waitForRetry ? { wait: options.waitForRetry } : {}) }).catch(() => null) : null;
        if (!shown) {
          decisionDegraded = true;
          card.degraded.push("decision needed");
          card.why.push({ text: "decision needed", class: "host" });
          result.conclusion = degradedConclusion(result);
        }
      }
    }
    // A later answer may change the card of a run already kept: keep this one too, and say which is newest.
    const rechecked = event.kind === "edited" && event.recheck
      ? sha256(jcs({ delivery: event.recheck, card, conclusion: result.conclusion })) : undefined;
    if (rechecked) {
      result.healthDecisionKey = sha256(jcs({ health: result.healthDecisionKey ?? null, recheck: rechecked }));
      // The test run's record already holds these observations.
      delete result.healthObservations;
    }
    const signedLevel = signedEvidenceLevel(result.level);
    if (signedLevel) {
      let signed: ReturnType<typeof signReceipt> | undefined;
      if (options.signingKey) {
        try {
          const subject = {
            repository: result.candidate?.repository ?? event.repository,
            commit: result.candidate?.revision ?? card.tested.commit,
            target: result.candidate?.target ?? card.tested.base,
            ...(result.healthSupervision ?? {}),
          };
          signed = signReceipt({
            schema_version: 1,
            id: `${card.evaluation_id}-${run.id}-${run.attempt}` +
              (result.approvalsKey ? `-approvals-${result.approvalsKey.slice(0, 16)}` : "") +
              (rechecked ? `-recheck-${rechecked.slice(0, 16)}` : ""),
            subject_digest: `sha256:${sha256(jcs(subject))}`,
            repository: event.repository,
            work: result.work,
            evaluation_id: card.evaluation_id,
            subject,
            card,
            conclusion: result.conclusion,
          }, options.signingKey);
        } catch {
          signed = undefined;
        }
      }
      if (!signed) {
        evidenceDegraded = true;
        card.degraded.push("unsigned");
        card.why.push({ text: "unsigned", class: "host" });
        result.conclusion = "failure";
      } else if (!options.evidence) {
        lost = true;
        card.degraded.push("results not kept");
        card.why.push({ text: "signed evidence store unavailable", class: "host" });
        result.conclusion = "failure";
        evidenceKept = false;
      } else {
        try {
          evidenceKept = await keepEvidence(options.evidence, signed, options.waitForRetry);
        } catch (error) {
          reportRecorderStorageError(evidenceRef, "keep failed", error);
          evidenceKept = false;
        }
        signedKept = evidenceKept;
        if (!evidenceKept) {
          lost = true;
          card.degraded.push("results not kept");
          card.why.push({ text: "signed evidence results not kept", class: "host" });
          result.conclusion = "failure";
        }
      }
    }
    if (result.candidate) {
      let kept = false;
      try {
        kept = await recordCandidate(options.records, {
          repository: result.candidate.repository,
          candidate_id: result.candidate.id,
          candidate_revision: result.candidate.revision,
          target_revision: result.candidate.target,
          member_work: result.candidate.member_work,
          status: result.candidate.stale ? "stale" : result.conclusion === "success" ? "verified" : "failed",
        }, options.waitForRetry);
      } catch {
        kept = false;
      }
      if (!kept) {
        candidateKept = false;
        lost = true;
        card.degraded.push("results not kept");
        card.why.push({ text: "candidate results not kept", class: "host" });
        result.conclusion = degradedConclusion(result);
      }
    }
    try {
      result.wrote = await keepRecord(options.records, {
        work: result.work, run: { id: run.id, attempt: run.attempt }, startedAt: run.startedAt,
        at: options.now().toISOString(), card, rules: result.rules,
        ...(result.outcome ? { outcome: { ...result.outcome, signed: signedKept } } : {}),
        ...(result.promiseObservations?.length ? { promiseObservations: result.promiseObservations } : {}),
        ...(card.overflow_ref ? { fullCard: renderCard(card) } : {}),
        ...(result.healthObservations ? { healthObservations: result.healthObservations } : {}),
        ...(result.healthDecisionKey ? { healthDecisionKey: result.healthDecisionKey } : {}),
      }, options.waitForRetry);
    } catch (error) {
      reportRecorderStorageError(recordsRef, "keep failed", error);
      result.wrote = false;
    }
    // CP-0062: once the signed record is kept, tighten the default-branch baseline through its own signed snapshot
    // and records-ref compare-and-swap. A refusal keeps the overlay and does not change this run's conclusion.
    if (result.wrote && result.healthTightening && options.evidence && options.signingKey) {
      const { floor, main_commit, observations, protected_tip, policy_resolved, complete, waived } = result.healthTightening;
      const kept = await keepHealthBaseline({
        records: options.records, evidence: options.evidence, key: options.signingKey, repository: event.repository, floor,
        admitted: { main_commit, observations, gates: { protected_tip, policy_resolved,
          evidence_proved: signedKept, run_complete: complete && !card.degraded.length, waived } },
        ...(options.waitForRetry ? { wait: options.waitForRetry } : {}),
      }).catch(() => undefined);
      if (kept) result.healthBaseline = kept;
      if (!kept || kept.status === "refused") {
        card.why.push({ text: `automatic health limits not tightened: ${tightenRefusalText(kept)}`, class: "host" });
      }
    }
    if (result.wrote) {
      for (const handoff of result.healthRequests ?? []) {
        const presented = await presentGateDecision({ ...handoff, store: options.records,
          ...(options.waitForRetry ? { wait: options.waitForRetry } : {}) }).catch(() => null);
        if (!presented && !result.card.degraded.includes("decision needed")) {
          decisionDegraded = true;
          result.card.degraded.push("decision needed");
          result.card.why.push({ text: "decision needed", class: "host" });
        }
      }
    }
    if (!result.wrote) {
      lost = true;
      card.degraded.push("results not kept");
      card.why.push({ text: "results not kept", class: "host" });
      result.conclusion = degradedConclusion(result);
    }
    result.wrote &&= evidenceKept && candidateKept;
    if (result.readinessHealth) result.readinessHealth.signed = signedKept;
  }
  // A live refresh can differ on redelivery even when its run and candidate proof do not.
  for (const result of results) {
    const refresh = result.healthMergeObservation;
    if (!refresh) continue;
    result.card.why.push({ text: refresh.text, class: "host" });
    if (refresh.requiredControlUnavailable) result.conclusion = "failure";
  }
  await reportHealthIntegrations(event, results, deps, options);
  const { evidence, signingKey } = options;
  if (evidence && signingKey) {
    for (const result of results) {
      const { readinessHealth: health, run, card } = result;
      if (!run || !health?.signed || !result.wrote) continue;
      const started = Date.parse(run.startedAt);
      const observed = options.now();
      if (!/^[1-9]\d{0,19}$/.test(run.id) || run.attempt > 999 ||
          !Number.isFinite(started) || started > observed.getTime()) continue;
      const areas = Object.fromEntries(Object.entries(health.local).map(([name, state]) => [name,
        state === "ready" && card.degraded.length ? "unknown" :
          health.replayRequired ? health.replayed?.[name]?.state ?? (state === "declined" ? state : "unknown") : state,
      ] satisfies [string, ObservedAreaHealth]));
      try {
        const signed = signReceipt(readinessHealthReceipt(card.tested.commit, {
          repository: event.repository.toLowerCase(), policy_digest: health.policyDigest,
          run_id: run.id, attempt: run.attempt, started_at: new Date(started).toISOString(),
          observed_at: observed.toISOString(), areas,
        }), signingKey);
        await keepEvidence(evidence, signed, options.waitForRetry);
      } catch (error) {
        reportRecorderStorageError(evidenceRef, "keep readiness health failed", error);
      }
    }
  }
  void initial;
  void lost;
  void evidenceDegraded;
  if (options.publishCheck !== false) {
    // A passing result is published only while what it rests on still holds; a failing one always may be.
    if (results.every(({ conclusion }) => conclusion !== "failure") && !await current(results, options)) {
      const only = results.length === 1 ? results[0]?.basis : undefined;
      if (only && attempt < 2) {
        return recordAll({ kind: "edited", repository: event.repository, number: only.pr,
          recheck: `${delivery.replace(/\+\d+$/u, "")}+${attempt + 1}` }, deps, options, attempt + 1);
      }
      for (const result of results) await notSettled(result, delivery, options);
    }
    await publish(results, summaries(results, options).text, options);
  }
  const listed = results.find(({ wrote, readinessHealth }) => wrote && readinessHealth?.signed);
  const defaultBranch = event.kind === "workflow_run" ? event.run.default_branch : undefined;
  if (listed?.readinessHealth && defaultBranch && evidence && signingKey && forge.defaultBranchTestRuns) {
    try {
      const tip = listed.card.tested.commit;
      const expected = `ref: refs/heads/${defaultBranch}\tHEAD\n${tip}\tHEAD`;
      const readTip = () => git(["ls-remote", "--symref", "origin", "HEAD"], { cwd: options.cwd });
      if ((await readTip()).trim() === expected) {
        const payload = await forge.defaultBranchTestRuns(defaultBranch, listed.readinessHealth.workflow, options.now());
        if ((await readTip()).trim() === expected) {
          const stamp = payload.window.to.replace(/[-:]/g, "");
          const subject = { kind: "commit", digest: readinessCommitDigest(tip) };
          const signed = signReceipt({
            id: `test-runs-${stamp}`, subject, claims: ["readiness:test-runs"], method: "observe",
            result: "pass", producer: { source: "ci" }, kind: "observation", payload,
          }, signingKey);
          await keepEvidence(evidence, signed, options.waitForRetry);
        }
      }
    } catch (error) {
      reportRecorderStorageError(evidenceRef, "keep readiness test runs failed", error);
    }
  }
  return results.map(({ card, conclusion, wrote }) => ({ card, conclusion, wrote }));
}

async function current(results: Evaluation[], options: RecordOptions): Promise<boolean> {
  for (const { basis } of results) {
    if (basis && !await stillCurrent(basis, options)) return false;
  }
  return true;
}

/** Answers or runs kept changing: say so, and keep that too, so a reader of the records sees what the check says. */
async function notSettled(result: Evaluation, delivery: string, options: RecordOptions): Promise<void> {
  const { card, run } = result;
  result.conclusion = "failure";
  card.degraded.push("not settled");
  card.why.push({ text: "not settled, run the check again", class: "host" });
  if (!run) return;
  try {
    await keepRecord(options.records, { work: result.work, run: { id: run.id, attempt: run.attempt }, startedAt: run.startedAt,
      at: options.now().toISOString(), card, rules: result.rules,
      healthDecisionKey: sha256(jcs({ unsettled: card, delivery })) }, options.waitForRetry);
  } catch (error) {
    reportRecorderStorageError(recordsRef, "keep failed", error);
  }
}

/** Why the recorder left the automatic limits as they were, in words; `undefined` is a write that failed. */
function tightenRefusalText(kept: KeepBaselineResult | undefined): string {
  if (kept?.status !== "refused") return "the new limits could not be written";
  const { reason } = kept.refusal;
  return {
    "cas-stale": "the records kept changing",
    unsigned: "the new limits could not be signed",
    "evidence-not-kept": "the signed copy could not be kept",
    "invalid-overlay": "the saved limits could not be read",
  }[reason] ?? reason;
}

async function reportHealthIntegrations(event: VerifyEvent, results: Evaluation[], deps: VerifyDeps,
  options: RecordOptions): Promise<void> {
  if (event.kind !== "workflow_run") return;
  const { run, repository } = event;
  if (run.event !== "push" || !run.default_branch || run.branch !== run.default_branch || run.repository !== repository) return;
  const relevant = results.filter((result) => result.healthIntegration && result.card.tested.commit === run.head);
  if (!relevant.length) return;
  const report = (text: string) => {
    for (const { card } of relevant) card.why.push({ text, class: "host" });
  };
  let anchor = options.healthIntegrationAnchor;
  let known: string[] = [];
  if (!anchor) {
    // The policy read is the default branch's own, at the pushed commit: never the pull request under review.
    const reviewed = await readIntegrationAnchor({
      cwd: options.cwd, head: run.head, repository, default_branch: run.default_branch,
      forge: options.forge, records: options.records,
      evidence: options.evidence, verifyKey: options.healthIntegrationVerifyKey ?? options.signingKey,
      policy: (ref) => deps.policy ? deps.policy(ref, options.cwd) : loadPolicy({ ref, cwd: options.cwd }),
    }).catch(() => ({ anchor: undefined, reason: "the reviewed anchor could not be checked" }));
    anchor = reviewed.anchor;
    known = "known" in reviewed ? reviewed.known ?? [] : [];
    if (!anchor) {
      report(`integration readiness: unknown · ${reviewed.reason}`);
      return;
    }
  }
  if (known.length) report(`integration items open when the start was adopted: ${known.join("; ")}`);
  const verifyKey = options.healthIntegrationVerifyKey ?? options.signingKey;
  const { evidence } = options;
  if (!evidence || !verifyKey) {
    report("integration readiness: unknown · signed integration receipts unavailable");
    return;
  }

  const facts = relevant.flatMap(({ wrote, healthIntegration }) => wrote && healthIntegration?.fact ? [healthIntegration.fact] : []);
  const observed = new Map(facts.length === 1 && facts[0] ? [[run.head, facts[0]]] : []);
  try {
    const inventory = await readHealthIntegrationInventory(options.cwd, anchor.commit, run.head, observed);
    const at = options.now();
    const signedLevel = relevant.every(({ level }) => signedEvidenceLevel(level));
    const replayed = await replayIntegrations({
      repository, default_branch: run.default_branch, anchor, inventory, verifyKey, now: at,
      records: signedLevel ? options.records : readOnlyStore(options.records),
      evidence: signedLevel ? evidence : readOnlyStore(evidence),
      ...(signedLevel && options.signingKey ? { signingKey: options.signingKey } : {}),
    });
    for (const result of relevant) {
      const health = result.healthIntegration!;
      const areas = Object.fromEntries(health.areas.map((area) => [area, "ready" as const]));
      const { areas: readiness } = evaluateAreaReadiness(areas, replayed.issues, at);
      if (result.readinessHealth?.replayRequired) {
        result.readinessHealth.replayed = evaluateAreaReadiness(result.readinessHealth.local, replayed.issues, at).areas;
      }
      const states = Object.values(readiness).map(({ state }) => state);
      const state = states.includes("declined") ? "declined" :
        states.includes("unknown") || replayed.issues.length ? "unknown" : "ready";
      const hold = states.some((value) => healthHoldsLane(value, "quick", "intake", health.enforced));
      // It says what should happen: nothing in Tenet stops express or quick work yet.
      const affected = Object.entries(readiness).filter(([, value]) => value.state !== "ready").map(([name]) => name);
      const found = replayed.issues.some(({ kind }) => kind === "provenance") ? "a record it cannot trust"
        : state === "declined" ? "a gap open for 24 hours" : "a gap";
      const disposition = hold ? ` · merge safety found ${found} in ${affected.join(", ")}; new express and quick work ` +
        "there should wait; Tenet does not stop it yet" : health.enforced ? "" : " · advisory";
      const reasons = [...new Set([
        ...replayed.integrations.flatMap(({ reason }) => reason ? [reason] : []),
        ...replayed.issues.filter(({ kind }) => kind === "provenance").map(({ id }) => "integration provenance unresolved for " + id),
      ])];
      result.card.why.push({
        text: `integration readiness: ${state}${disposition}${reasons.length ? " · " + reasons.join(", ") : ""}`,
        class: "host",
      });
    }
  } catch {
    report("integration readiness: unknown · first-parent history or integration records unavailable");
  }
}

const summaryLimit = 60_000;
const overflowNotice = "check summary exceeded 60,000 characters; full proof card in refs/tenet/records";
const overflowPointer = "\n… (truncated at 60,000 characters · full proof card in refs/tenet/records)";
const lostPointer = "\n… (truncated at 60,000 characters · full proof card could not be kept)";

export function sharedSummaryLayout(works: string[], limit = summaryLimit) {
  const headings = works.map((work) => works.length > 1 ? `Pull request #${work.slice(3)}\n` : "");
  const overhead = headings.reduce((total, heading) => total + heading.length, 0) + Math.max(0, works.length - 1);
  return { headings, overhead, budget: Math.max(0, Math.floor((limit - overhead) / Math.max(1, works.length))) };
}

function degradedConclusion(result: Pick<Evaluation, "conclusion" | "level">): Conclusion {
  return result.conclusion === "failure" || result.level === "verify" || result.level === "assure" ? "failure" : "neutral";
}

export function renderRecordSummary(result: Pick<Evaluation, "card" | "run" | "work" | "wrote" | "level" | "conclusion">,
  render: RecordOptions["render"], budget: number) {
  try {
    return { text: render(result.card, budget), overflow: false };
  } catch (error) {
    if (!(error instanceof SummaryOverflow)) throw error;
    const alreadyFlagged = result.card.degraded.includes(overflowNotice);
    const recordsLost = result.card.degraded.includes("results not kept") || !result.run;
    if (!alreadyFlagged && !recordsLost) {
      if (result.card.health && result.run) result.card.overflow_ref =
        `proof/${result.work}/${result.card.evaluation_id}/${result.run.id}-${result.run.attempt}-card.md`;
      result.card.degraded.push(overflowNotice);
      result.card.why.push({ text: overflowNotice, class: "host" });
    }
    if (!result.card.health) result.conclusion = degradedConclusion(result);
    const pointer = recordsLost && !result.wrote ? lostPointer : overflowPointer;
    const room = Math.max(0, budget - pointer.length);
    const partial = error.essential.slice(0, room).replace(/[\uD800-\uDBFF]$/, "");
    return { text: partial + pointer.slice(0, budget), overflow: true };
  }
}

function summaries(results: Evaluation[], options: RecordOptions): { text: string; overflow: boolean } {
  const { headings, budget } = sharedSummaryLayout(results.map(({ work }) => work));
  let overflow = false;
  const text = results.map((result, index) => {
    const heading = headings[index] ?? "";
    const part = renderRecordSummary(result, options.render, budget);
    overflow ||= part.overflow;
    return heading + part.text;
  }).join("\n");
  if (text.length > summaryLimit) throw new RangeError("required proof details exceed the check summary limit");
  return { text, overflow };
}

async function publish(results: Evaluation[], summary: string, options: RecordOptions): Promise<void> {
  const first = results[0];
  if (!first) return;
  const conclusion = results.some((result) => result.conclusion === "failure") ? "failure" :
    results.some((result) => result.conclusion === "neutral") ? "neutral" : "success";
  await options.forge.upsertCheckRun({
    head: first.candidate?.revision ?? first.card.tested.head,
    conclusion,
    summary,
  });
}

async function evaluate(event: VerifyEvent, pr: PullRequest | undefined, deps: VerifyDeps, options: RecordOptions): Promise<Evaluation> {
  const { forge, cwd } = options;
  const mergeGroup = event.kind === "workflow_run" && event.run.event === "merge_group";
  // At `assure` a commit without a linked account makes the committers unknown; set once the policy is loaded.
  let everyAccount = false;
  const waiverSubject = async (number: number) => {
    const pull = pr?.number === number ? pr : await forge.getPullRequest(number);
    if (everyAccount && !forge.pullRequestCommitters) throw new Error("the committers cannot be read");
    return { author: pull.author ?? "", committers: await forge.pullRequestCommitters?.(number, everyAccount) ?? [] };
  };
  const head = commit(event.kind === "workflow_run" && pr?.mergeCommit === event.run.head
    ? event.run.head
    : pr?.head ?? (event.kind === "workflow_run" ? event.run.head : ""));
  let run = event.kind === "workflow_run" ? event.run : null;
  const mergedPush = event.kind === "workflow_run" && event.run.event === "push" && pr?.mergeCommit === event.run.head;
  let base = mergeGroup ? undefined : event.kind === "workflow_run" && mergedPush ? event.base : pr?.base ?? (event.kind === "workflow_run" ? event.base : undefined);
  let policyBase = mergeGroup ? undefined : event.kind === "workflow_run" && mergedPush
    ? event.policyBase ?? event.base ?? pr?.base
    : base ?? (event.kind === "workflow_run" ? event.policyBase : undefined);
  let policyLevelHint: Policy["level"] | undefined;
  let loaded = policyBase ? await policyFor(commit(policyBase), deps, options).catch((error) => {
    const level: unknown = Reflect.get(error as object, "policyLevel");
    if (level === "observe" || level === "protect" || level === "verify" || level === "assure") {
      policyLevelHint = level;
    }
    return undefined;
  }) : undefined;
  let workflow = options.workflow ?? loaded?.policy.ci?.test_workflow ?? (mergeGroup ? run?.workflow ?? "Tenet tests" : "Tenet tests");
  everyAccount = loaded?.policy.level === "assure";
  if (!run) run = await forge.latestRun(head, workflow);
  // Read before the answers are, so that a change made while they are read is seen.
  const basis = pr && !pr.mergedAt && loaded?.policy.approvals && signedEvidenceLevel(loaded.policy.level)
    ? { pr: pr.number, head, workflow, run, digest: await basisDigest(pr.number, options) } : undefined;

  const host: string[] = [];
  let unavailable = false;
  let data: BundleData[] = [];
  let historyMissing = false;
  if (!run) { unavailable = true; host.push("waiting for tests"); }
  else {
    try {
      if (run.repository !== event.repository || run.head !== head || (loaded && !matchesWorkflow(run, workflow))) throw new Error("workflow does not match target policy");
      const downloaded = await forge.downloadBundles(run);
      if (downloaded.missing || !downloaded.total) {
        if (mergeGroup) throw new MergeGroupRefusal("merge-queue candidate bundle unavailable; re-run the test workflow");
        unavailable = true;
        host.push(downloaded.expiredAt && event.kind === "edited" ? `tests from ${downloaded.expiredAt} expired · push or re-run` :
          downloaded.total ? `not checked: ${downloaded.missing} of ${downloaded.total} bundles unavailable` : "waiting for tests");
      } else {
        if (mergeGroup) {
          base = mergeGroupBase(downloaded.bundles, run);
          policyBase = base;
          loaded = await policyFor(base, deps, options).catch(() => undefined);
          if (!loaded || loaded.warning || loaded.ref !== base) {
            throw new MergeGroupRefusal("merge-queue target policy or kit unavailable; re-run the test workflow at the target");
          }
          everyAccount = loaded.policy.level === "assure";
          workflow = options.workflow ?? loaded.policy.ci?.test_workflow ?? "Tenet tests";
          if (!matchesWorkflow(run, workflow)) {
            throw new MergeGroupRefusal("merge-queue run does not match the target test workflow; re-run the configured test workflow");
          }
        }
        base ??= downloaded.bundles[0]?.bundle.tested.base;
        if (!base) throw new Error("bundle has no target revision");
        if (mergedPush) {
          const firstParents = async () =>
            (await git(["rev-list", "--first-parent", run.head], { cwd })).trim().split("\n");
          let ancestors = await firstParents();
          // The record job checks out one commit deep, so the base may only be missing from local history.
          // The pull request's own head comes in the same bounded fetch, so nothing later fetches it without a bound.
          // Two commits join a merge or a squash of one commit, and 101 most longer changes. A change or a push
          // past that needs the whole history, or its outcome is lost: CI §4 step 3 already reads the pull request
          // head's full ancestry, commits only, so that is the last step here.
          const wanted = base;
          const joined = async () => ancestors.includes(wanted) && (!pr ||
            await git(["merge-base", commit(pr.base), commit(pr.head)], { cwd }).then(() => true, () => false));
          for (const depth of ["--depth=2", "--depth=101", "--unshallow"]) {
            if (await joined() ||
                (await git(["rev-parse", "--is-shallow-repository"], { cwd })).trim() !== "true") break;
            try {
              await git(["fetch", depth, "--no-tags", "--no-write-fetch-head", "--filter=blob:none", "origin",
                commit(run.head), ...pr ? [`refs/pull/${pr.number}/head`] : []], { cwd });
            } catch (error) {
              historyMissing = true;
              throw error;
            }
            ancestors = await firstParents();
          }
          if (!ancestors.includes(base)) throw new Error("bundle base is not a first-parent ancestor of the merged head");
        }
        if (!policyBase && !loaded) loaded = await policyFor(commit(base), deps, options).catch((error) => {
          const level: unknown = Reflect.get(error as object, "policyLevel");
          if (level === "observe" || level === "protect" || level === "verify" || level === "assure") {
            policyLevelHint = level;
          }
          return undefined;
        });
        everyAccount ||= (loaded?.policy.level ?? policyLevelHint) === "assure";
        data = await verifiedBundles(downloaded.bundles, run, base, workflow, forge);
        if (!pr && data.some(({ bundle }) => bundle.tested.commit !== run?.head)) {
          throw new Error("non-PR tested revision differs from workflow run");
        }
        const forgedCandidateMetadata = pr && data.some(({ bundle }) =>
          ["x-candidate-id", "x-candidate-ref", "x-member-work"]
            .some((key) => Reflect.get(bundle, key) !== undefined));
        if (forgedCandidateMetadata) throw new Error("candidate binding is not valid for a pull-request run");
        const tested = data[0]?.bundle.tested;
        if (!tested || data.some((item) => jcs(item.bundle.tested) !== jcs(tested))) throw new Error("matrix tested different revisions");
        const candidateMetadata = data.map(({ bundle }) => jcs({
          id: Reflect.get(bundle, "x-candidate-id") ?? null,
          ref: Reflect.get(bundle, "x-candidate-ref") ?? null,
          members: Reflect.get(bundle, "x-member-work") ?? null,
        }));
        if (new Set(candidateMetadata).size !== 1) throw new Error("matrix candidate binding differs");
      }
    } catch (error) {
      if (error instanceof MergeGroupRefusal) throw error;
      if (mergeGroup) throw new MergeGroupRefusal(`merge-queue candidate bundle refused: ${error instanceof Error ? error.message : "bundle unavailable"}; re-run the test workflow`);
      unavailable = true;
      data = [];
      const refused = refusedBundle(run.id, error instanceof Error ? error.message : "bundle unavailable");
      host.push(historyMissing
        ? "not checked: the history of the merged change could not be fetched · re-run the recorder job"
        : `not checked: bundle refused (${refused.code})`);
    }
  }

  // With no history there is nothing to compare, so the head stands alone and nothing more is fetched for it.
  const tested = data[0]?.bundle.tested ??
    { commit: head, kind: "head", head, base: historyMissing ? head : base ?? head } as const;
  const candidateId = data[0] ? Reflect.get(data[0].bundle, "x-candidate-id") : undefined;
  const candidateRef = data[0] ? Reflect.get(data[0].bundle, "x-candidate-ref") : undefined;
  const candidateMembers = data[0] ? Reflect.get(data[0].bundle, "x-member-work") : undefined;
  const fixedCandidate = !pr && tested.kind === "merge-candidate";
  const validCandidateBinding = fixedCandidate &&
    validCandidateId(candidateId) &&
    typeof candidateRef === "string" && /^refs\/[A-Za-z0-9._/-]+$/.test(candidateRef) &&
    Array.isArray(candidateMembers) && candidateMembers.length > 0 &&
    candidateMembers.every((member) =>
      typeof member === "string" && /^pr-[1-9]\d*$/.test(member));
  if (fixedCandidate && !validCandidateBinding) {
    unavailable = true;
    host.push("not checked: merge candidate binding unavailable");
  }
  let body = pr?.body ?? "";
  let memberBodies: string[] | undefined;
  const memberHeads: string[] = [];
  if (validCandidateBinding && Array.isArray(candidateMembers)) {
    const bodies: string[] = [];
    for (const member of candidateMembers) {
      const match = typeof member === "string" ? /^pr-(\d+)$/.exec(member) : null;
      if (!match?.[1]) {
        unavailable = true;
        host.push("not checked: merge candidate member work unavailable");
        continue;
      }
      try {
        const memberPull = await forge.getPullRequest(Number(match[1]));
        bodies.push(memberPull.body);
        memberHeads.push(memberPull.head);
      } catch {
        unavailable = true;
        host.push(`not checked: merge candidate ${member} unavailable`);
      }
    }
    body = bodies.join("\n");
    memberBodies = bodies;
  }
  let acceptance = memberBodies ? parseCandidateAcceptance(memberBodies) : parseAcceptance(body);
  const problems = acceptance.problems.map((finding) => `${finding.code}: ${finding.message}`);
  let evidence = noEvidence();
  let subject = emptySubject;
  let reportFindings: Finding[] = [];
  let touched: Awaited<ReturnType<VerifyDeps["touched"]>> = [];
  let deltas: Awaited<ReturnType<VerifyDeps["deltas"]>> = [];
  let declared: Awaited<ReturnType<typeof declaredTags>> = { acceptance: {}, requirement: {} };
  let weakened: Awaited<ReturnType<typeof weakening>> = { found: false, by: [], notes: [], not_checked: [] };
  let candidateStale = false;
  let healthInitialRecords: RecordsSnapshot | null = null;
  let healthInitialWaivers: Record<string, string> | null = null;
  const currentRevision = options.currentCandidateRevision ?? remoteCandidateRevision;
  const policyBlobAt = options.policyBlob ?? (async (ref: string, project: string) =>
    (await git(["rev-parse", `${ref}:tenet.yaml`], { cwd: project })).trim());
  let outcomeTouchesPacket: boolean | undefined;
  let careful: Careful | undefined;
  let promiseObservations: PromiseRecord[] | undefined;
  let health: Awaited<ReturnType<typeof collectHealth>> | undefined;
  const healthPolicyProblems: string[] = [];
  let approvedHealthPolicy = false;
  let healthDecisionKey: string | undefined;
  let definition: DefinitionAwaitingApproval | null = null;
  let expressChange: ExpressChange | undefined;
  const notes: string[] = [];
  if (loaded?.warning) host.push(loaded.warning);
  if (!loaded) { unavailable = true; host.push("not checked: target policy or kit unavailable"); }
  if (loaded) {
    const { policy } = loaded;
    const read = deps.policy ?? ((ref, project) => loadPolicy({ ref, cwd: project }));
    const headPolicy = await read(tested.commit, cwd).catch(() => undefined);
    for (const [name, indicator] of Object.entries(headPolicy?.health?.indicators ?? {})) {
      const inherited = policy.health?.indicators[name];
      if (!inherited) {
        if (policy.level === "verify" || policy.level === "assure") {
          healthPolicyProblems.push(`new health indicator ${name} requires an approved change-policy decision (TN-POLICY-RULE-DECISION)`);
        } else notes.push(`${name} · new health indicator starts in observe mode`);
        continue;
      }
      try { enforceHealthScope(inherited, indicator); }
      catch (error) {
        healthPolicyProblems.push(`health indicator ${name} cannot loosen inherited scope (${(error as { code: string }).code})`);
      }
    }
    const degradedChanged: string[] = [];
    const infoChanged: string[] = [];
    for (const [name, baseCheck] of Object.entries(policy.checks ?? {})) {
      const headCheck = headPolicy?.checks?.[name];
      if (!headCheck || headCheck.run === baseCheck.run &&
        JSON.stringify(headCheck.setup ?? []) === JSON.stringify(baseCheck.setup ?? [])) continue;
      const failed = data.some(({ bundle }) =>
        bundle.checks.some((entry) => entry.name === name && entry.outcome !== "success"));
      if (failed) degradedChanged.push(name);
      else infoChanged.push(name);
    }
    if (degradedChanged.length) {
      host.push(`check command changed for ${degradedChanged.join(", ")}; runs base policy (takes effect after merge)`);
    }
    if (infoChanged.length) {
      notes.push(`check command changed for ${infoChanged.join(", ")}; runs base policy (takes effect after merge)`);
    }
    if (data.length) {
      try {
        const hasProposed = data.some(({ bundle }) => bundle.checks.some(proposedCheck));
        const proposal = hasProposed && (policy.level === "observe" || policy.level === "protect")
          ? headPolicy : undefined;
        evidence = await readEvidence(data, policy, proposal?.checks);
      }
      catch (error) {
        unavailable = true;
        const refused = refusedBundle(run?.id ?? "unknown", error instanceof Error ? error.message : "invalid reports");
        host.push(`not checked: bundle refused (${refused.code})`);
      }
    }
    if (evidence.timedOut) { unavailable = true; host.push("not checked: check timed out"); }
    let snapshot: Subjects | undefined;
    try {
      snapshot = await (options.checkout ?? checkoutTested)(tested,
        { cwd, ...(pr && !historyMissing ? { number: pr.number } : {}) });
      candidateStale = snapshot.stale;
      if (snapshot.stale) host.push("merge-candidate-stale");
      if (validCandidateBinding && typeof candidateRef === "string") {
        const current = await currentRevision(candidateRef, cwd).catch(() => null);
        if (policy.health && typeof candidateId === "string" && Array.isArray(candidateMembers)) {
          const candidate = { id: candidateId, tested_commit: tested.commit, member_work: candidateMembers as string[] };
          [healthInitialRecords, healthInitialWaivers] = await Promise.all([
            options.records.read([overlayPath]).catch(() => null),
            readHealthMergeWaivers({
              records: options.records, policy, repository: event.repository, candidate, target: tested.base, at: options.now(),
              subject: waiverSubject, policyDigest: await policyDigestAt(cwd, tested.base),
            }).catch(() => null),
          ]);
        }
        candidateStale ||= current !== tested.commit;
        if (candidateStale) host.push("merge-candidate-stale");
      }
      for (const memberHead of memberHeads) {
        try {
          await git(["merge-base", "--is-ancestor", commit(memberHead), tested.commit], { cwd: snapshot.cwd });
        } catch {
          candidateStale = true;
          host.push("merge-candidate-stale");
        }
      }
      const checked = await deps.check({ cwd: snapshot.cwd, ci: true, base: tested.base });
      reportFindings = checked.findings;
      const specOptions = { cwd: snapshot.cwd, prefix: policy.specs.id_prefix };
      [touched, deltas, declared, weakened] = await Promise.all([
        deps.touched(
          tested.base,
          tested.commit,
          Reflect.get(acceptance, "implements") as string[],
          specOptions,
        ),
        deps.deltas(tested.base, tested.commit, specOptions),
        declaredTags(tested.base, tested.commit, policy.specs.id_prefix, { cwd: snapshot.cwd }),
        weakening(tested.base, tested.commit, {
          cwd: snapshot.cwd,
          test_files: Object.values(policy.checks ?? {}).flatMap((check) => {
            const globs: unknown = Reflect.get(check, "x-test-files");
            return Array.isArray(globs) ? globs.filter((glob): glob is string => typeof glob === "string" && !!glob) : [];
          }),
        }),
      ]);
      const { firstSetup, ...surfaces } = await changedSurfaces(tested, policy, snapshot.cwd);
      if (mergedPush && pr && run?.conclusion === "success" && run.branch && run.branch === run.default_branch &&
          tested.commit === run.head && !snapshot.stale) {
        if (pr.mergedAt) {
          try {
            const scanned = await mergedPromiseObservations({ cwd: snapshot.cwd, commit: tested.commit, records: policy.paths.records });
            promiseObservations = scanned.admitted.map((observation) =>
              ({ ...observation, repository: event.repository, policyRevision: decisionRevision(loaded!.ref) }));
            notes.push(...scanned.refused.map((reason) => `unadmitted promise observation ${reason}`));
          } catch (error) {
            reportRecorderStorageError(recordsRef, "promise observation read failed", error);
            host.push("not checked: merged promise observations unavailable");
            unavailable = true;
          }
        }
        const recordsDir = path.posix.normalize(policy.paths.records.replaceAll("\\", "/")).replace(/\/$/, "");
        const packetRoot = recordsDir === "." ? "packets/" : `${recordsDir}/packets/`;
        const local = { cwd: snapshot.cwd, env: { GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" } };
        const ranges = [[`${pr.base}...${pr.head}`], [`${tested.commit}^1`, tested.commit]];
        const changes = await Promise.all(ranges.map((range) => git([
          "--literal-pathspecs", "diff", "--name-only", "--no-renames", "-z", ...range, "--", packetRoot,
        ], local))).catch(() => null);
        if (changes) outcomeTouchesPacket = changes.some((paths) => paths.length > 0);
        if (outcomeTouchesPacket && pr.mergedAt) {
          const read = await readCareful({
            cwd: snapshot.cwd, merge: tested.commit, mergedAt: pr.mergedAt, head: pr.head, base: pr.base, pr: pr.number,
            repository: event.repository, records: policy.paths.records, prefix: policy.specs.id_prefix, owners: policy.owners ?? [],
            level: requestedLevel(policy), author: pr.author, bots: policy.bots ?? [],
            ...(forge.pullRequestCommitters ? { committers: () => forge.pullRequestCommitters!(pr.number, everyAccount) } : {}),
            shared: { ...(await options.records.readDecisions?.(pr.number))?.files,
              ...(await options.records.readFiledDecisions?.())?.files },
            judgeCards: await judgeCardDigests(policy),
          }).catch(() => ({ ineligible: "evaluation-unavailable" }));
          if (read && "ineligible" in read) notes.push(`careful outcome: ${read.ineligible}`);
          else if (read && policy.level !== "observe" && policy.level !== "protect") {
            notes.push("careful outcome: careful-policy-ineligible");
          } else if (read) {
            careful = read;
            // A careful change is accepted against its approved criteria, never the pull request description.
            acceptance = { ...acceptance, items: read.items, digest: (read.data.criteria_digest ?? "").slice("sha256:".length), problems: [] } as
              typeof acceptance;
          }
        }
      }
      if (pr && !pr.mergedAt && forge.postDecisionRequest) {
        definition = await definitionAwaitingApproval(tested.base, tested.commit, policy.paths?.records ?? "tenet", snapshot.cwd)
          .catch(() => null);
      }
      if (policy.express && pr && !pr.mergedAt) {
        expressChange = await readExpressChange(tested.base, tested.commit, snapshot.cwd).catch(() => undefined);
      }
      if (firstSetup) notes.push("First-time setup: protected Tenet files are expected in this pull request.");
      subject = {
        ...emptySubject,
        ...await (deps.specification ? deps.specification(tested.base, tested.commit, policy, snapshot.cwd)
          : specifications(tested.base, tested.commit, policy, snapshot.cwd, deps)),
        ...surfaces,
      };
      if (policy.health) {
        const limits = await readAutomaticLimits(options.records, policy);
        if (limits === "invalid") host.push("automatic health limits could not be read");
        health = await collectHealth(tested, policy, data, snapshot.cwd, weakened.by.map(({ file }) => file), laneHealthChecks(policy),
          limits === "invalid" ? undefined : limits);
        if (health.incomparable.length) {
          host.push(`automatic health limits do not match the reviewed baseline: ${health.incomparable.join(", ")}`);
        }
        subject.protected = [...new Set([...subject.protected, ...health.tamper.protectedPaths])].sort();
      }
    } finally { await snapshot?.close(); }
  }

  if (evidence.sealedDirty) {
    unavailable = true;
    host.push("not checked: sealed check changed tracked files (TN-SEALED-DIRTY)");
  }
  if (!unavailable && evidence.missing) host.push("not checked: test report missing");
  if (!unavailable && evidence.malformed) host.push("not checked: test report malformed");
  if (!unavailable && !evidence.missing && !evidence.malformed && evidence.report.inconclusive) host.push("not checked: 0 test cases discovered");
  if (evidence.checkFailedAfterPass) host.push("check failed after its tests passed");
  if (data.some(({ bundle }) => bundle.checks.some(proposedCheck))) host.push("proposed check · approve tenet.yaml to pin");
  const work = mergeGroup && typeof candidateId === "string" && validCandidateId(candidateId) ? mergeGroupWork(candidateId) :
    pr ? `pr-${pr.number}` : "main";
  const policyBlob = loaded ? await policyBlobAt(loaded.ref, cwd) : "";
  const implemented = subject.requirements.filter((item) =>
    (Reflect.get(acceptance, "implements") as string[]).includes(item.id))
    .map(({ id, blessed_digest }) => ({ id, blessed_digest })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const evaluation = evaluationId({
    repository: event.repository, work, tested_commit: tested.commit, base: tested.base,
    acceptance_digest: acceptance.digest, implemented, policy_blob: policyBlob, tenet_version: options.version,
  });
  const healthRequests: GateDecisionHandoff[] = [];
  const appliedWaivers: Array<string | undefined> = [];
  const now = options.now();
  const campaignCommitters = forge.pullRequestCommitters?.bind(forge);
  const campaignLevel = loaded?.policy.level === "verify" || loaded?.policy.level === "assure" ? loaded.policy.level :
    loaded?.policy.findings?.some(({ code }) => code === "TN-POLICY-LEVEL-UNAVAILABLE")
      ? await campaignTargetLevel(cwd, tested.base) : undefined;
  const campaign = pr && loaded && !loaded.warning && (campaignLevel === "verify" || campaignLevel === "assure")
    ? await campaignRecord({
      cwd, base: tested.base, head: tested.commit, records: loaded.policy.paths?.records ?? "tenet", repository: event.repository,
      store: options.records, pr: pr.number, ...(pr.author ? { author: pr.author } : {}),
      ...(campaignCommitters ? { loadCommitters: () => campaignCommitters(pr.number, everyAccount) } : {}),
      owners: loaded.policy.owners ?? [], level: campaignLevel,
      protected: subject.protected, at: now.toISOString(),
    }).catch(() => undefined) : undefined;
  if (campaign) {
    notes.push(campaign.inheritance.inherited ? "campaign approval: inherited" :
      campaign.unavailable ? `campaign approval: unavailable (${campaign.unavailable})` :
      `campaign approval: not inherited (${campaign.inheritance.reason})`);
    healthDecisionKey = sha256(jcs({ health: healthDecisionKey ?? null, campaign: {
      child: campaign.child, ...(campaign.campaign ? { parent: campaign.campaign.id } : {}),
      inheritance: campaign.inheritance, ...(campaign.unavailable ? { unavailable: campaign.unavailable } : {}),
    } }));
  }
  if (campaign?.campaign && !campaign.inheritance.inherited && campaign.inheritance.reason === "no-decision" &&
      loaded && pr?.author && !pr.mergedAt && forge.postDecisionRequest && campaignRequestEligible(campaign, subject.protected) &&
      !await campaignRequestPending(options.records, pr.number, event.repository, campaign.campaign, evaluation)) {
    const owners = loaded.policy.owners ?? [];
    if (owners.length) healthRequests.push({
      gate: { next: { action: "request-decision" } }, commit: pr.head, publish: forge.postDecisionRequest.bind(forge, pr.number),
      request: { repository: event.repository, work, target: campaign.campaign.id,
        subject: { kind: "campaign", digest: campaign.campaign.digest, base: decisionRevision(tested.base) },
        decision_kind: "approve", decision_name: "campaign-approval",
        question: `Approve campaign ${campaign.campaign.id} for its targets and scope?`,
        choices: [{ id: "1", label: "stop" }, { id: "2", label: "revise" }, { id: "3", label: "approve" }],
        evaluation_id: evaluation, policy_revision: decisionRevision(tested.base), allowed_actors: owners.map(({ id }) => id) },
      proof: { owners: owners.map(({ id, forge_accounts }) => ({ id, forge_accounts: forge_accounts ?? [] })),
        level: loaded.policy.level, pr_author: pr.author, minimum_strength: "forge-verified" },
    });
  }
  if (health && loaded) {
    const { policy } = loaded;
    const decisions = pr?.number && options.records.readDecisions
      ? await options.records.readDecisions(pr.number).catch(() => undefined) : undefined;
    const decisionsForChange = pr && decisions ? recordedHealthDecisions(decisions.files, event.repository, pr.number, undefined,
      loaded.requiredLevel ?? requestedLevel(policy)) : [];
    approvedHealthPolicy = decisionsForChange.some(({ decision }) => decision.kind === "approve" && decision.name === "change-policy" &&
      decision.target !== anchorTarget && decision.evaluation_id === evaluation && decision.proof.policy_revision === decisionRevision(tested.base) &&
      decision.subject.digest === decisionRevision(tested.commit) &&
      countsWithoutSignature(decision.proof.strength, policy.level));
    if (pr?.author && decisions && forge.pullRequestCommitters) {
      const committers = await forge.pullRequestCommitters(pr.number, everyAccount).catch(() => undefined);
      if (committers) {
        const authorized = recordedHealthDecisions(decisions.files, event.repository, pr.number, {
          policyRevision: decisionRevision(tested.base), policyDigest: await policyDigestAt(cwd, tested.base),
          owners: policy.owners ?? [], author: pr.author,
          committers, bots: policy.bots ?? [],
        }, loaded.requiredLevel ?? requestedLevel(policy));
        const healthNotes = applyHealthDecisions({ results: health.results, policy, areas: health.areas,
        records: authorized, tested, evaluation,
        subject: { author: pr.author, committers }, now,
        appliedWaiver: (id) => appliedWaivers.push(id) });
        // Combined with what is there already, never over it: two states must not share one record key.
        if (healthNotes.length || approvedHealthPolicy) healthDecisionKey = sha256(jcs({ healthNotes, approvedHealthPolicy,
          ...(healthDecisionKey === undefined ? {} : { prior: healthDecisionKey }) }));
        notes.push(...healthNotes);
      }
    }
    const observed = options.records.readHealthObservations
      ? await options.records.readHealthObservations(Array.from({ length: 31 }, (_, offset) =>
        new Date(now.getTime() - offset * 86_400_000).toISOString().slice(0, 7))).catch(() => []) : [];
    for (const result of health.results) {
      const indicator = policy.health?.indicators[result.indicator];
      if (!indicator) continue;
      const ownerIds = resolveHealthOwners(policy, health.areas.get(result.area), indicator);
      if (observed.length) {
        const counters = healthCounters(observed.filter((item) => item.indicator === result.indicator), ownerIds, now);
        if (counters.demotionFlag) notes.push(`${result.indicator} exceeded its health finding budget · ${counters.owners.join(", ")}`);
      }
      if (result.status !== "regressed" || result.mode === "observe" || !pr?.author ||
        pr.mergedAt || !forge.postDecisionRequest || !ownerIds.length) continue;
      const pending = Object.entries(decisions?.files ?? {}).some(([filename, bytes]) => {
        if (!filename.startsWith("decisions/requests/")) return false;
        const request = JSON.parse(bytes) as { repository?: string; work?: string; evaluation_id?: string; target?: string; expires_at?: string; decision_name?: string };
        return request.decision_name === "accept-health-regression" && request.repository === event.repository && request.work === work &&
          request.evaluation_id === evaluation && request.target === result.indicator && Date.parse(request.expires_at ?? "") > now.getTime();
      });
      if (pending) continue;
      const expiry = defaultHealthWaiverExpiry(now, policy.health?.waiver_max_days);
      const publishDecision = forge.postDecisionRequest.bind(forge, pr.number);
      healthRequests.push({
        gate: { next: { action: "request-decision" } }, commit: pr.head, publish: publishDecision,
        request: { repository: event.repository, work, target: result.indicator,
          subject: { kind: "change", digest: decisionRevision(tested.commit), base: decisionRevision(tested.base) }, decision_kind: "waive",
          decision_name: "accept-health-regression", question: `Accept the ${result.indicator} regression for this evaluation?`,
          choices: [], evaluation_id: evaluation, policy_revision: decisionRevision(tested.base), allowed_actors: ownerIds, expires_at: expiry },
        proof: { owners: (policy.owners ?? []).filter(({ id }) => ownerIds.includes(id))
          .map(({ id, forge_accounts, keys }) => ({ id, forge_accounts: forge_accounts ?? [], ...(keys ? { keys } : {}) })), level: policy.level,
          pr_author: pr.author, minimum_strength: "forge-verified", waiver: { scope: { area: result.area, indicator: result.indicator }, expiry },
          bots: (policy.bots ?? []).flatMap((bot) => bot.forge_accounts ?? []),
          finding_ids: result.findingKeys?.map((key) => result.indicator + "/" + key) ?? [] },
      });
    }
  }
  if (definition && loaded && pr?.author && forge.postDecisionRequest &&
      !(campaign?.child === definition.work && campaign.inheritance.inherited)) {
    const asked = await definitionRequest(definition, {
      policy: loaded.policy, pr: { number: pr.number, head: pr.head, author: pr.author }, repository: event.repository,
      tested, evaluation, records: options.records, publish: forge.postDecisionRequest.bind(forge, pr.number),
    });
    if (asked.handoff) healthRequests.push(asked.handoff);
    if (asked.note) {
      notes.push(asked.note);
      // A redelivery of the same run now renders a different card, so it is kept under its own key.
      healthDecisionKey = sha256(jcs({ health: healthDecisionKey ?? null, definition: asked.note }));
    }
  }
  if (loaded && pr?.author && !pr.mergedAt && forge.postDecisionRequest) {
    const asked = await anchorRequest({
      cwd, pr: { number: pr.number, head: pr.head, author: pr.author }, repository: event.repository,
      policy: loaded.policy, base: tested.base, records: options.records, now,
      evidence: options.evidence, verifyKey: options.healthIntegrationVerifyKey ?? options.signingKey,
      load: (ref) => deps.policy ? deps.policy(ref, cwd) : loadPolicy({ ref, cwd }),
      publish: forge.postDecisionRequest.bind(forge, pr.number),
    }).catch(() => ({ handoff: undefined, note: "reviewed anchor: the approval request could not be prepared" }));
    if (asked.handoff) healthRequests.push(asked.handoff);
    if (asked.note) notes.push(asked.note);
  }
  const reports = evidence.report;
  const requirements = touched.flatMap(({ id, why }) => {
    const info = subject.requirements.find((item) => item.id === id);
    if (!info) return [];
    const { blessed_digest: _digest, ...description } = info;
    const result = itemResults([{ id }], reports, { acceptance: declared.requirement })[0];
    return [{ ...description, why, tests: result?.tests ?? noTests }];
  });
  const items = itemResults(acceptance.items, reports, declared).map(({ first_failure, ...item }, index) => ({
    id: item.id, text: acceptance.items[index]?.text ?? "",
    result: unavailable || evidence.missing || evidence.malformed || evidence.report.inconclusive ? "not-run" as const : item.result,
    coverage: item.coverage, tests: item.tests, names: item.names, authorship: item.authorship,
    ...(first_failure ? { first_failure: first_failure.full_name } : {}),
  }));
  if (careful) {
    const { passed, failed: missed } = pinnedPasses(careful, reports, declared);
    careful.data.passed_cases = passed;
    careful.reasons.push(...missed.map((id) => `pinned-case-not-passed:${id}`));
  }
  const failed = reports.cases.filter((item) => item.status === "fail" || item.status === "error");
  const mutations = evidence.mutations.length && loaded
    ? await gitSubject(tested.commit, { records_dir: loaded.policy.paths.records }, { cwd }).then((subject) =>
      evidence.mutations.map((entry) => mutationCardEntry(entry, subject, options.producerSource ?? "ci", run ?? { id: "", attempt: 1 })))
      .catch(() => { notes.push("Mutation evidence subject unavailable"); return []; })
    : [];
  for (const { check, diagnostic } of evidence.mutationDiagnostics) notes.push(`Mutation ${check}: ${diagnostic}`);
  for (const entry of evidence.mutations) for (const problem of entry.problems) notes.push(`Mutation ${entry.check}: ${problem}`);
  const card: ProofCard = {
    schema_version: 1,
    evaluation_id: evaluation,
    tested, acceptance_digest: acceptance.digest, requirements, items,
    tests: {
      report: evidence.mutationOnly ? "missing" : evidence.malformed ? "malformed" : evidence.missing ? "missing" : "ok",
      total: reports.cases.length, passed: reports.cases.filter((item) => item.status === "pass").length,
      failed: failed.length, skipped: reports.cases.filter((item) => item.status === "skip").length, failing: failed.map((item) => item.full_name),
    },
    weakening: { found: weakened.found, by: weakened.by, not_checked: weakened.not_checked },
    ...(health ? { health: healthCard(health.results, health.tamper.watch), tamper: health.tamper.watch } : {}),
    workflow_changed: subject.workflow_changed, protected: subject.protected, blessings_changed: subject.blessings_changed,
    deltas: deltas.map(({ doc, added, modified, removed }) => ({ doc, added: added.length, modified: modified.length, removed: removed.length })),
    rules: [], badge: subject.blessed ? "advisory" : "intent-not-yet-blessed", why: [], degraded: [...problems, ...host],
    ...(mutations.length ? { "x-mutation": mutations } : {}),
  };
  for (const finding of reportFindings) {
    if (finding.code === "TN-POLICY-ALPHA0-CAP" && (finding.rule === "citations-valid" || finding.rule === "budget")) {
      notes.push(finding.message);
    }
  }
  const level = loaded?.requiredLevel ?? policyLevelHint ?? loaded?.policy.level ?? "observe";
  const admission = pr && health && loaded && !loaded.warning
    ? await pullHealthAdmission(pr, health, loaded.policy, level, event, options,
      (ref) => deps.policy ? deps.policy(ref, options.cwd) : loadPolicy({ ref, cwd: options.cwd }), campaign) : undefined;
  if (admission?.advice) notes.push(admission.advice);
  const ruleOutcomes = checkReasons(card, reportFindings, problems, unavailable);
  const unresolvedHealthPolicy = healthPolicyProblems.filter((problem) => !approvedHealthPolicy || !problem.includes("TN-POLICY-RULE-DECISION"));
  if (health && loaded) {
    const { policy } = loaded;
    const exceptions = health.results.filter((item) => item.blocks || item.status === "regressed" && item.mode === "advise");
    const reason = [
      ...unresolvedHealthPolicy,
      ...exceptions.map((item) =>
        `${item.indicator} in ${item.area} ${item.status === "regressed" ? "regressed" : "is unknown"} (${item.code ?? "TN-GATE-UNKNOWN"})`),
    ].join(" · ");
    ruleOutcomes.push({ rule: "health-ratchet", mode: unresolvedHealthPolicy.length ? "enforce" : ruleMode(policy, "health-ratchet"), would_block: !!reason, reason });
    for (const name of health.tamper.rules) {
      const outcome = ruleOutcomes.find(({ rule }) => rule === name);
      if (!outcome) continue;
      outcome.mode = ruleMode(policy, name);
      if (name === "protected-surfaces" && approvedHealthPolicy) outcome.would_block = false;
      if (name === "tests-not-weakened" && health.tamper.suppressionPaths.length) {
        outcome.would_block = true;
        outcome.reason = [outcome.reason, `Pinned check suppression in ${health.tamper.suppressionPaths.join(", ")}`].filter(Boolean).join(" · ");
      }
    }
  }
  if (!health && unresolvedHealthPolicy.length) {
    ruleOutcomes.push({ rule: "health-ratchet", mode: "enforce", would_block: true, reason: unresolvedHealthPolicy.join(" · ") });
  }
  if (admission?.hold) {
    const { lane, areas, issues } = admission.hold;
    const reason = `new ${lane} work in ${areas.join(", ")} is held: missing signed integration records for ` +
      `${issues.join(", ")}; restore those records or re-run the recorder at verify, then re-run this check`;
    const rule = ruleOutcomes.find(({ rule }) => rule === "health-ratchet");
    if (rule) {
      rule.would_block = true;
      rule.reason = [rule.reason, reason].filter(Boolean).join(" · ");
    } else ruleOutcomes.push({ rule: "health-ratchet", mode: "enforce", would_block: true, reason });
    notes.push(reason);
  }
  // Nothing here runs unless the target or the change asks for `assure`.
  const externalHoldout = forge.externalHoldoutCheck?.bind(forge);
  const assure = loaded && !loaded.warning ? await assureGate({
    cwd, repository: event.repository, policy: loaded.policy, base: loaded.ref, tested: tested.commit, pr, evaluation,
    loadHead: () => deps.policy ? deps.policy(tested.commit, cwd) : loadPolicy({ ref: tested.commit, cwd }),
    records: options.records, evidence: options.evidence,
    verifyKey: options.healthIntegrationVerifyKey ?? options.signingKey, now,
    ...(externalHoldout ? { captureHoldout: async (binding, appId) => {
      const { evidence, signingKey, waitForRetry } = options;
      if (!run || unavailable || !evidence || !signingKey) return null;
      try {
        const result = await externalHoldout(binding.tested_commit, binding.check, appId);
        if (result === null) return null;
        return await keepHoldoutObservation(binding, appId, result, evidence, signingKey, waitForRetry) ? result.id : null;
      } catch {
        return null;
      }
    } } : {}),
  }) : null;
  // The signed activation clears the protected-file refusal for the level change in tenet.yaml and nothing beside it.
  if (assure?.levelOnly && card.protected.length === 1 && card.protected[0] === "tenet.yaml") {
    for (const outcome of ruleOutcomes) if (outcome.rule === "protected-surfaces") outcome.would_block = false;
  }
  if (assure?.missing.length) {
    const reason = `assure: missing ${assure.missing.join("; ")}`;
    ruleOutcomes.push({ rule: "person-present-policy", mode: "enforce", would_block: true, reason });
    notes.push(reason);
  }
  // A later delivery of this run can find other approvals or observations: it is kept beside the first record and its
  // signed evidence, never over them. A first delivery keeps the usual names.
  const assureKey = assure && run && await options.records.read([`proof/${work}/latest`])
    .then(({ files }) => Object.values(files).some((bytes) => bytes.includes(evaluation)), () => false)
    ? sha256(jcs(assure.missing)) : undefined;
  if (assureKey) healthDecisionKey = sha256(jcs({ health: healthDecisionKey ?? null, assure: assureKey }));
  if (assure?.request && pr && forge.postDecisionRequest) {
    healthRequests.push({ gate: { next: { action: "request-decision" } }, commit: pr.head,
      publish: forge.postDecisionRequest.bind(forge, pr.number), ...assure.request });
  }
  const counted: Array<[string, string[]]> = [];
  const owed = loaded && pr ? await approvalsOwed({ policy: loaded.policy, level, cwd, repository: event.repository,
    base: pr.base, head: card.tested.head, pr, records: options.records, forge, counted }) : undefined;
  // A later delivery of this run may find other approvals: it is kept beside the first record, never over it.
  const approvalsKey = counted.length || assureKey ? sha256(jcs(assureKey ? [counted, assureKey] : counted)) : undefined;
  if (counted.length) healthDecisionKey = sha256(jcs({ health: healthDecisionKey ?? null, approvals: approvalsKey }));
  if (owed) {
    ruleOutcomes.push({ rule: "approvals-by-risk", mode: "enforce", would_block: true, reason: owed });
    notes.push(owed);
  }
  card.rules = ruleOutcomes.filter((item) => item.would_block);
  card.why = whyFor(card, host, notes);
  // R-092: policy from the base commit only, and only before the merge. A policy that fell back grants nothing.
  if (loaded?.policy.express && !loaded.warning && run && pr && !pr.mergedAt) {
    Object.assign(card, { "x-express": await expressGrant({
      policy: loaded.policy, change: expressChange, card, checks: data.flatMap(({ bundle }) => bundle.checks),
      run, signed: !!options.signingKey, pr: pr.number, state: pr.state, store: options.records, wait: options.waitForRetry,
    }) });
  }
  const tamperBlocks = health && ruleOutcomes.some((outcome) => health.tamper.rules.some((rule) => rule === outcome.rule) && outcome.mode === "enforce" && outcome.would_block);
  const healthFails = unresolvedHealthPolicy.length || health?.results.some(({ blocks }) => blocks) || tamperBlocks;
  const blocked = card.rules.length || card.degraded.length || card.tests.failed || unavailable;
  const conclusion: Conclusion = healthFails || (blocked && (level === "verify" || level === "assure"))
    ? "failure"
    : blocked ? "neutral" : "success";
  // CP-0062: a default-branch run carries what it may tighten; the reviewed floor is the one at the tested commit.
  const floor = work === "main" && health && loaded && autoTighten(loaded.policy)
    ? await readHealthFloor(tested.commit, cwd).catch(() => undefined) : undefined;
  const healthTightening = floor && health && loaded
    ? {
      floor, main_commit: tested.commit, observations: healthTighteningObservations(loaded.policy, health.results),
      protected_tip: protectedDefaultBranchTip(run, policyBase, tested.commit),
      policy_resolved: loaded.ref === policyBase && !loaded.warning,
      complete: evidenceComplete({ available: !unavailable, reports: !evidence.missing && !evidence.malformed,
        failedTests: failed.length, checks: data.flatMap(({ bundle }) => bundle.checks), results: health.results,
        rules: ruleOutcomes }),
      waived: health.results.some(({ status }) => status === "waived"),
    } : undefined;
  const candidate = validCandidateBinding && typeof candidateId === "string" &&
    typeof candidateRef === "string" && Array.isArray(candidateMembers) && candidateMembers.length > 0
    ? {
      id: candidateId,
      repository: event.repository,
      revision: tested.commit,
      target: tested.base,
      member_work: Array.isArray(candidateMembers)
        ? candidateMembers.filter((item): item is string => typeof item === "string" && !!item)
        : [],
      stale: candidateStale,
    }
    : null;
  let healthMergeObservation: Evaluation["healthMergeObservation"];
  if (candidate && run && loaded?.policy.health && typeof candidateRef === "string") {
    const mergeCandidate = { id: candidate.id, tested_commit: candidate.revision, member_work: candidate.member_work };
    const observation = await observeHealthMerge({
      cwd, run, workflow, candidate: mergeCandidate, policy: loaded.policy,
      candidateRef, target: candidate.target, policyDigest: policyBlob,
      reportsDigest: loaded.warning || loaded.ref !== candidate.target || unavailable || evidence.missing || evidence.malformed
        ? null : sha256(jcs(data.map(({ bundle }) => ({ run: bundle.run, checks: bundle.checks })))),
      initialRecords: healthInitialRecords, initialWaivers: healthInitialWaivers,
      passed: !candidate.stale && conclusion === "success",
      readWaivers: async (at) => readHealthMergeWaivers({
        records: options.records, policy: loaded.policy, repository: event.repository,
        candidate: mergeCandidate, target: candidate.target, at, subject: waiverSubject,
        policyDigest: await policyDigestAt(cwd, candidate.target),
      }),
      at: options.now, forge, readRevision: currentRevision,
      readRecords: () => options.records.read([overlayPath]),
      readPolicyDigest: async () => {
        const refreshed = await policyFor(candidate.target, deps, options);
        return !refreshed.warning && refreshed.ref === candidate.target ? policyBlobAt(candidate.target, cwd) : null;
      },
    });
    const detail = observation.findings.length ? ` (${observation.findings.join(", ")})` : "";
    healthMergeObservation = {
      text: `merge safety: ${observation.verdict}${detail} · refresh before merging`,
      requiredControlUnavailable: (observation.verdict === "re-evaluate" || observation.verdict === "unavailable") &&
        (level === "verify" || level === "assure") && ruleMode(loaded.policy, "health-ratchet") === "enforce",
    };
  }
  const healthIntegration = health && loaded && !loaded.warning ? {
    areas: [...health.areas.keys()].sort(),
    enforced: health.results.some(({ mode }) => mode === "enforce"),
    ...(run?.conclusion === "success" && conclusion === "success" && pr?.mergeCommit === tested.commit &&
        pr.mergedAt && Date.parse(pr.mergedAt) <= now.getTime() && appliedWaivers.every((id) => id !== undefined)
      ? { fact: { integrated_at: pr.mergedAt, work_ids: [work], evaluation_id: evaluation,
        waiver_decision_ids: appliedWaivers.filter((id): id is string => id !== undefined) } } : {}),
  } : undefined;
  let readinessHealth: Evaluation["readinessHealth"];
  if (event.kind === "workflow_run" && signedEvidenceLevel(level) && run?.event === "push" && run.repository === event.repository &&
      protectedDefaultBranchTip(run, policyBase, tested.commit) && loaded && loaded.ref === policyBase && !loaded.warning) {
    const names = Object.keys(loaded.policy.readiness?.areas ?? {});
    const digest = names.length ? await policyDigestAt(cwd, tested.commit) : null;
    if (digest) {
      const local = Object.fromEntries(names.map((name): [string, ObservedAreaHealth] => {
        const enforced = health?.results.filter((item) => item.area === name && item.mode === "enforce" &&
          item.status !== "not-applicable") ?? [];
        if (unavailable || unresolvedHealthPolicy.length || tamperBlocks) return [name, "unknown"];
        if (enforced.some((item) => item.status === "regressed" && item.blocks)) return [name, "declined"];
        const holding = !evidence.missing && !evidence.malformed && enforced.length > 0 &&
          enforced.every((item) => item.gateCredit > 0 && !item.coverage_unverified &&
            (item.status === "holding" || item.status === "improved"));
        return [name, holding ? "ready" : "unknown"];
      }));
      readinessHealth = {
        policyDigest: digest, workflow, local, replayRequired: !!(options.healthIntegrationAnchor || loaded.policy.health?.integration_anchor),
      };
    }
  }
  return { card, conclusion, wrote: false, work, run, rules: ruleOutcomes, level, candidate,
    ...(readinessHealth ? { readinessHealth } : {}),
    ...(promiseObservations?.length ? { promiseObservations } : {}),
    ...(admission?.hold ? { healthAdmission: admission.hold } : {}),
    ...(healthIntegration ? { healthIntegration } : {}),
    ...(healthMergeObservation ? { healthMergeObservation } : {}),
    ...(!unavailable && loaded && !loaded.warning && !evidence.missing && !evidence.malformed && !evidence.report.inconclusive &&
      (outcomeTouchesPacket === false || careful) && run && pr?.title && pr.createdAt && pr.mergedAt && pr.mergeCommit
      ? { outcome: {
        pull: {
          number: pr.number, title: pr.title, createdAt: pr.createdAt, mergedAt: pr.mergedAt,
          mergeCommit: pr.mergeCommit, lastEditedAt: pr.lastEditedAt === undefined ? "unknown" : pr.lastEditedAt,
        },
        people: {
          merger: pr.mergedBy,
          owners: (loaded.policy.owners ?? []).flatMap(({ forge_accounts }) => forge_accounts ?? []),
          bots: (loaded.policy.bots ?? []).flatMap(({ forge_accounts }) => forge_accounts ?? []),
        },
        run, acceptance, touchesPacket: !!careful, ...(careful ? { careful } : {}), unavailable: false, checkFailedAfterPass: evidence.checkFailedAfterPass, level, now,
        ruleModes: Object.fromEntries(ruleOutcomes.map(({ rule }) => [rule, ruleMode(loaded.policy, rule)])),
      } }
      : {}),
    ...(healthDecisionKey ? { healthDecisionKey } : {}),
    ...(approvalsKey ? { approvalsKey } : {}),
    ...(basis ? { basis } : {}),
    ...(health && loaded && healthSupervisionSubject(loaded.policy, health.results) ? { healthSupervision: healthSupervisionSubject(loaded.policy, health.results) } : {}),
    ...(healthRequests.length ? { healthRequests } : {}),
    ...(health ? { healthObservations: healthObservations(health.results, work, now.toISOString()) } : {}),
    ...(healthTightening ? { healthTightening } : {}) };
}

/** The judge card, when the locked kit gives it a read-only step. */
async function judgeCardDigests(policy: Policy): Promise<string[]> {
  const step = await loopStep(policy, "build", "inspect");
  if (step.card !== "judge" || step.tools !== "read-only") return [];
  const kit = await loadKit(policy);
  return ["sha256:" + sha256(await readFile(path.join(kit.path, "agents", "judge.md"), "utf8"))];
}

/** The recorder's `approve-definition` request: once for these bytes under this evaluation. */
async function definitionRequest(definition: DefinitionAwaitingApproval, input: {
  policy: Policy; pr: { number: number; head: string; author: string }; repository: string;
  tested: { commit: string; base: string }; evaluation: string; records: RecordsStore;
  publish: GateDecisionHandoff["publish"];
}): Promise<{ handoff?: GateDecisionHandoff; note?: string }> {
  const owner = input.policy.owners?.[0];
  if (!owner || !input.records.readDecisions) return {};
  const stored = await input.records.readDecisions(input.pr.number).catch(() => undefined);
  if (!stored) return {};
  const work = `pr-${input.pr.number}`;
  let malformed: string | undefined;
  const parsed = (prefix: string) => Object.entries(stored.files).filter(([filename]) => filename.startsWith(prefix))
    .flatMap(([filename, bytes]) => {
      try { return [JSON.parse(bytes) as Record<string, string>]; }
      catch { malformed ??= filename; return []; }
    });
  const shown = new Set(parsed("decisions/presentations/").map(({ request_id }) => request_id));
  const open = parsed("decisions/requests/").some((request) => request.decision_name === APPROVE_DEFINITION &&
    request.repository === input.repository && request.work === work && request.target === definition.work &&
    request.definition_digest === definition.definition_digest && request.criteria_digest === definition.criteria_digest &&
    request.evaluation_id === input.evaluation &&
    shown.has(request.request_id));
  const about = (decision: Record<string, unknown> | null | undefined) => decision?.name === APPROVE_DEFINITION &&
    decision.target === definition.work && decision["x-criteria-digest"] === definition.criteria_digest &&
    (decision.subject as { digest?: unknown }).digest === definition.definition_digest;
  const answers = parsed(`observations/${work}/`).map((entry) => (entry as { data?: { repository?: unknown;
    source_kind?: string; observation?: unknown; decision?: Record<string, unknown> | null; candidate?: Record<string, unknown> } }).data)
    .filter((answer) => answer?.repository === input.repository);
  const isActive = decisionRecordFilter(Object.entries(stored.files), input.repository);
  const active = answers.filter((answer) => isActive("", answer));
  const answered = active.find((answer) => about(answer!.decision))?.decision;
  // An answer that disagrees with an earlier one is kept only as a candidate.
  const given = new Set(active.map((answer) => answer!.candidate ?? answer!.decision).filter(about)
    .map((decision) => `${String(decision!.kind)} ${String(decision!.choice_id ?? "")}`));
  if (malformed) return { note: message("TN-SCHEMA", { path: malformed, schema: "records", pointer: "" }).message };
  if (given.size > 1) {
    return { note: "approve-definition: the answers on this definition disagree; " +
      "change definition.md or criteria.json to get a new review and request" };
  }
  if (answered) {
    return answered.kind === "approve" && answered["x-assurance"] === "detected"
      ? { note: `approve-definition by ${String(answered.actor)}: detected, not independently verified ` +
          `(no host binding attests credential separation) · pull request opened by ${String(answered["x-opened-by"])}` }
      : {};
  }
  if (open) return {};
  // A bot, or the Owner's own account, opening the pull request means an agent session may hold the Owner's access.
  const sessionAccounts = [...(owner.forge_accounts ?? []), ...(input.policy.bots ?? []).flatMap((bot) => bot.forge_accounts ?? [])];
  // The decision schema takes a commit only with its algorithm named.
  const revision = `${input.tested.base.length === 64 ? "sha256" : "sha1"}:${input.tested.base}`;
  return { handoff: {
    gate: { next: { action: "request-decision" } }, commit: input.pr.head, publish: input.publish,
    request: {
      repository: input.repository, work, target: definition.work,
      subject: { kind: "definition", digest: definition.definition_digest, base: revision },
      decision_kind: "approve", decision_name: APPROVE_DEFINITION,
      definition_digest: definition.definition_digest, criteria_digest: definition.criteria_digest,
      question: `Approve the definition of ${definition.work} (${definition.title.replace(/[\r\n`<>@]+/g, " ")})?`,
      choices: [...definitionChoices], evaluation_id: input.evaluation, policy_revision: revision,
      allowed_actors: [owner.id],
    },
    proof: { owners: [{ id: owner.id, forge_accounts: owner.forge_accounts ?? [], ...(owner.keys ? { keys: owner.keys } : {}) }], level: input.policy.level,
      pr_author: input.pr.author, minimum_strength: "forge-verified",
      bots: (input.policy.bots ?? []).flatMap((bot) => bot.forge_accounts ?? []),
      ...(sessionAccounts.some((account) => sameLogin(account, input.pr.author)) ? { agent_session_owner: owner.id } : {}) },
  } };
}

export type GateDecisionHandoff = {
  gate: { next: { action: string } };
  request: DecisionRequestInput | null;
  proof: DecisionProof | null;
  commit: string;
  publish: (markdown: string) => Promise<{ visible_source_id: string; presented_at: string }>;
};

export async function presentGateDecision(input: GateDecisionHandoff & {
  store: RecordsStore;
  wait?: () => Promise<unknown>;
}): Promise<DecisionPresentation | null> {
  const { request, proof } = input;
  if (input.gate.next.action !== "request-decision" || !request || !proof) return null;
  const pinned = makeRequest(request);
  if (!await retainDecisionRequest(input.store, pinned, input.wait)) return null;
  const displayed = await input.publish(renderRequest(pinned));
  if (!displayed.visible_source_id || !Number.isFinite(Date.parse(displayed.presented_at))) return null;
  const presentation: DecisionPresentation = {
    ...displayed, commit: input.commit, proof, request_id: pinned.request_id, repository: pinned.repository,
    work: pinned.work, evaluation_id: pinned.evaluation_id,
  };
  return await retainDecisionPresentation(input.store, pinned, presentation, input.wait) ? presentation : null;
}
