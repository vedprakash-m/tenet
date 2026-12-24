import { commandHelp } from "../core/cli-help.js";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseDocument } from "yaml";
import { git } from "../core/git.js";
import { mapDiff } from "../core/diff-mapper.js";
import { sha256 } from "../core/hash.js";
import { message } from "../core/messages.js";
import { errorFinding, fail, version } from "../core/output.js";
import { signingKeyFromEnvironment } from "../core/sign.js";
import { validate } from "../core/schema.js";
import { loadPolicy, verifyLock, type Policy } from "../policy/index.js";
import { healthAreaDefinitions, requestedLevel } from "../policy/load.js";
import { policyDigestAt } from "../verify/policy-digest.js";
import { needsRecheck } from "../verify/recheck.js";
import { isHealthFormat } from "../reports/health.js";
import { check } from "../specs/check.js";
import { deltas } from "../specs/deltas.js";
import { parseDoc } from "../specs/parse.js";
import { sectionDigest } from "../specs/sections.js";
import { touched } from "../specs/touched.js";
import type { Finding, ProofCard } from "../types/generated.js";
import { autoTighten } from "../verify/health-effective.js";
import { decodeBundle, type BundleData, type CheckEntry, type VerifyDeps } from "../verify/bundle.js";
import { renderCard, renderCheckSummary } from "../verify/card.js";
import { configuredWorkflowFile, GitHubForge, githubRequest, lifecycleDelivery, workflowRun, type ForgeAdapter } from "../verify/forge.js";
import { requiredHealthChecks } from "../verify/health.js";
import { laneHealthChecks } from "../verify/health-record.js";
import { MergeGroupRefusal } from "../verify/merge-group.js";
import { record, StaleRecorderDelivery, type VerifyEvent } from "../verify/record.js";
import { ForgeRecordsNotKept, GitRecords, persistDecisionAnswer, readProofRecord, recordForgeEvent, type LifecyclePack, type RecordsStore } from "../verify/records.js";
import { bundleExisting, runChecks, type RunChecksOptions } from "../verify/run-checks.js";
import { recordFixHints } from "../verify/fix-hints-file.js";
import { parseDecisionReply } from "../verify/decisions.js";
import { GitEvidence } from "../verify/evidence.js";
import { subject } from "../kernel/subjects.js";
import { latestAcceptedResult } from "../work/assignments.js";
import { refuseQuickPullRequestMutation, selectedWork } from "../work/records.js";

const deps: VerifyDeps = { check, touched, deltas, parseDoc, sectionDigest };

function object(input: unknown): Record<string, unknown> {
  return input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
}
function oid(input: unknown): string {
  if (typeof input !== "string" || !/^(?!0+$)(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(input)) throw new Error("CI event has an invalid commit");
  return input;
}
function number(input: unknown, minimum: number): number {
  const value = typeof input === "number" || typeof input === "string" && /^\d+$/.test(input) ? Number(input) : NaN;
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error("CI event has an invalid run or pull request number");
  return value;
}
function required(input: unknown): string {
  if (typeof input !== "string" || !input.trim()) throw new Error("CI event information is missing");
  return input;
}
function usage(detail: string): { findings: Finding[]; exitCode: number } {
  const code = "TN-USAGE-VERIFY";
  return {
    findings: [{ code, severity: "error", rule: null, file: null, line: null, ...message(code, { command: "verify", detail }) }],
    exitCode: 2,
  };
}

export function isSignReply(body: string): boolean {
  return parseDecisionReply(body)?.kind === "sign";
}

export function decisionBotAccounts(policy: { bots?: readonly { forge_accounts?: readonly string[] }[] } | null): string[] | null {
  return policy === null ? null : policy.bots?.flatMap((bot) => bot.forge_accounts ?? []) ?? [];
}

export function recorderEvent(event: Record<string, unknown>, env: NodeJS.ProcessEnv): VerifyEvent {
  const repository = required(env.GITHUB_REPOSITORY);
  if (object(event.repository).full_name !== repository) throw new Error("CI event repository differs from the current repository");
  if (env.GITHUB_EVENT_NAME === "pull_request_target" && event.action === "edited") {
    return { kind: "edited", repository, number: number(event.number ?? object(event.pull_request).number, 1) };
  }
  if (env.GITHUB_EVENT_NAME !== "workflow_run" || event.action !== "completed") throw new Error("expected a completed workflow or edited pull request");
  const raw = object(event.workflow_run);
  const run = workflowRun({ ...raw, repository: { ...object(event.repository), ...object(raw.repository) } });
  // The capture workflow runs on a review or a reply, so its run carries that event.
  const capture = run.workflow === "Tenet decision capture" && (run.event === "issue_comment" || run.event === "pull_request_review");
  const mergeGroup = run.event === "merge_group" && run.workflow !== "Tenet decision capture" &&
    run.path !== ".github/workflows/tenet-decision-capture.yml";
  if (run.event && !capture && !mergeGroup && run.event !== "pull_request" && run.event !== "push") {
    throw new Error("expected a pull request or push workflow run");
  }
  if (run.event === "push" && run.branch && run.default_branch && run.branch !== run.default_branch) {
    throw new Error("push workflow run is not on the default branch");
  }
  const pulls = Array.isArray(raw.pull_requests) ? raw.pull_requests.map((item) => number(object(item).number, 1)) : [];
  return { kind: "workflow_run", repository, run, pulls };
}

export async function producerOptions(event: Record<string, unknown>, env: NodeJS.ProcessEnv, cwd: string): Promise<RunChecksOptions> {
  const gitOptions = { cwd };
  const repository = required(env.GITHUB_REPOSITORY);
  if (repository !== object(event.repository).full_name) throw new Error("CI event repository differs from the current repository");
  const hasCandidate = env.GITHUB_EVENT_NAME === "merge_group";
  if (env.GITHUB_EVENT_NAME !== "pull_request" && env.GITHUB_EVENT_NAME !== "push" && !hasCandidate) {
    throw new Error("expected a pull request, merge group, or push event");
  }
  const pr = object(event.pull_request);
  const mergeGroup = object(event.merge_group);
  const tested = oid((await git(["rev-parse", "HEAD"], gitOptions)).trim());
  const hasPull = env.GITHUB_EVENT_NAME === "pull_request";
  const head = hasPull ? oid(object(pr.head).sha) : hasCandidate ? oid(mergeGroup.head_sha) : oid(event.after);
  const base = hasPull ? oid(object(pr.base).sha) : hasCandidate ? oid(mergeGroup.base_sha) : oid(event.before);
  const candidateRef = typeof mergeGroup.head_ref === "string" ? mergeGroup.head_ref : undefined;
  const memberWork = Array.isArray(mergeGroup.member_work)
    ? mergeGroup.member_work.filter((item): item is string => typeof item === "string")
    : candidateRef
      ? [...candidateRef.matchAll(/(?:^|[-/])pr-(\d+)(?=$|[-/])/g)].map((match) => `pr-${match[1]}`)
      : [];
  if ((!hasPull && tested !== head) || (env.GITHUB_SHA && oid(env.GITHUB_SHA) !== tested)) throw new Error("checkout differs from the CI subject");
  const rawOutcome = env.TENET_TEST_OUTCOME;
  const outcome = rawOutcome === "success" || rawOutcome === "failure" || rawOutcome === "cancelled" || rawOutcome === "skipped" ? rawOutcome : undefined;
  return {
    cwd, repository, ci: true, ...(outcome ? { outcome } : {}),
    ...(hasPull ? { pr: number(event.number ?? pr.number, 1) } : {}),
    ...(hasCandidate && candidateRef ? {
      candidate_id: sha256(candidateRef).slice(0, 24),
      candidate_ref: candidateRef,
    } : {}),
    ...(hasCandidate && memberWork.length ? {
      member_work: memberWork,
    } : {}),
    tested: {
      commit: tested,
      kind: hasCandidate || tested !== head ? "merge-candidate" : "head",
      head,
      base,
    },
    run: { id: String(number(env.GITHUB_RUN_ID, 1)), attempt: number(env.GITHUB_RUN_ATTEMPT, 1),
      workflow: required(env.GITHUB_WORKFLOW), job: required(env.GITHUB_JOB), index: number(env.TENET_JOB_INDEX ?? "0", 0) },
  };
}

type VerifyCommandContext = {
  args: string[];
  options: Record<string, string | boolean | string[]>;
  cwd: string;
  json: boolean;
  now: () => Date;
};

async function gitOptional(args: string[], cwd: string): Promise<string | null> {
  try {
    return (await git(args, { cwd })).trim() || null;
  } catch {
    return null;
  }
}

async function localDefaultBranch(cwd: string): Promise<string> {
  const remoteHead = await gitOptional(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], cwd);
  if (remoteHead) {
    const slash = remoteHead.indexOf("/");
    const branch = slash >= 0 ? remoteHead.slice(slash + 1) : remoteHead;
    if (branch && await gitOptional(["rev-parse", "--verify", "--quiet", branch], cwd)) return branch;
    if (await gitOptional(["rev-parse", "--verify", "--quiet", remoteHead], cwd)) return remoteHead;
  }
  for (const candidate of ["main", "master", "origin/main", "origin/master"]) {
    if (await gitOptional(["rev-parse", "--verify", "--quiet", candidate], cwd)) return candidate;
  }
  return await gitOptional(["branch", "--show-current"], cwd) ?? "HEAD";
}

function parsePorcelainPaths(output: string): string[] {
  const tokens = output.split("\0");
  const paths: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const entry = tokens[index];
    if (!entry || entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    paths.push(entry.slice(3));
    if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") index += 1;
  }
  return [...new Set(paths)].sort();
}

function parseCheckAttrs(output: string): Map<string, { text?: string; eol?: string }> {
  const tokens = output.split("\0");
  const attrs = new Map<string, { text?: string; eol?: string }>();
  for (let index = 0; index + 2 < tokens.length; index += 3) {
    const filePath = tokens[index];
    const name = tokens[index + 1];
    const value = tokens[index + 2];
    if (!filePath || !name || value === undefined) continue;
    const current = attrs.get(filePath) ?? {};
    if (name === "text") current.text = value;
    else if (name === "eol") current.eol = value;
    attrs.set(filePath, current);
  }
  return attrs;
}

function hasLineEndingConflict(
  bytes: Buffer,
  attr: { text?: string; eol?: string } | undefined,
  autocrlf: string,
): boolean {
  let hasCrlf = false;
  let hasBareLf = false;
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] !== 10) continue;
    if (index > 0 && bytes[index - 1] === 13) hasCrlf = true;
    else hasBareLf = true;
  }
  const eol = attr?.eol;
  if (eol === "lf") return hasCrlf;
  if (eol === "crlf") return hasBareLf;
  if (eol !== undefined && eol !== "unspecified") return false;
  const textManaged = attr?.text === "set" || attr?.text === "auto";
  if (autocrlf === "true" && hasBareLf) return true;
  return textManaged && hasCrlf && hasBareLf;
}

async function findLineEndingConflict(cwd: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const safecrlf = (await gitOptional(["config", "--get", "--bool", "core.safecrlf"], cwd))?.toLowerCase();
  if (safecrlf !== "true") return null;
  const autocrlf = (await gitOptional(["config", "--get", "core.autocrlf"], cwd))?.toLowerCase() ?? "false";
  const scratchStatus = await git(["status", "--porcelain=v1", "-z", "-uall"], { cwd, env }).catch(() => "");
  const candidates = parsePorcelainPaths(scratchStatus);
  if (candidates.length === 0) return null;
  const attrOutput = await git(["check-attr", "-z", "text", "eol", "--stdin"], {
    cwd,
    env,
    input: `${candidates.join("\0")}\0`,
  }).catch(() => "");
  const attrs = parseCheckAttrs(attrOutput);
  for (const filePath of candidates) {
    const attr = attrs.get(filePath);
    if (attr?.text === "unset") continue;
    const bytes = await readFile(path.join(cwd, ...filePath.split("/"))).catch(() => null);
    if (!bytes || bytes.includes(0)) continue;
    if (hasLineEndingConflict(bytes, attr, autocrlf)) return filePath;
  }
  return null;
}

async function workingTreePreviewCommit(cwd: string, head: string, now: () => Date): Promise<string> {
  const scratch = await mkdtemp(path.join(tmpdir(), "tenet-local-index-"));
  const env: NodeJS.ProcessEnv = {
    LC_ALL: "C",
    LANG: "C",
    GIT_INDEX_FILE: path.join(scratch, "index"),
    GIT_AUTHOR_NAME: "Tenet Local Preview",
    GIT_AUTHOR_EMAIL: "local@tenet.invalid",
    GIT_COMMITTER_NAME: "Tenet Local Preview",
    GIT_COMMITTER_EMAIL: "local@tenet.invalid",
    GIT_AUTHOR_DATE: now().toISOString(),
    GIT_COMMITTER_DATE: now().toISOString(),
  };
  try {
    await git(["read-tree", head], { cwd, env });
    try {
      await git(["add", "-A"], { cwd, env });
    } catch (error) {
      const conflictPath = await findLineEndingConflict(cwd, env).catch(() => null);
      if (conflictPath) {
        const words = message("TN-ENV-LINE-ENDINGS", { path: conflictPath });
        throw { ...fail("TN-ENV-LINE-ENDINGS", words.message, words.fix), file: conflictPath };
      }
      throw error;
    }
    const tree = (await git(["write-tree"], { cwd, env })).trim();
    const headTree = (await git(["rev-parse", `${head}^{tree}`], { cwd })).trim();
    if (tree === headTree) return head;
    return (await git(["commit-tree", tree, "-p", head, "-m", "tenet local preview"], { cwd, env })).trim();
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export function checkFindings(bundle: BundleData["bundle"], policy: Policy, proposed?: Policy["checks"]): Finding[] {
  const findings: Finding[] = [];
  for (const entry of bundle.checks) {
    const configured = policy.checks?.[entry.name] ?? proposed?.[entry.name];
    const file = configured?.report_path ?? `.tenet/reports/${entry.name}.${configured?.report === "junit" ? "xml" : "json"}`;
    const mutation = (entry as CheckEntry)["x-mutation-diagnostic"];
    if (entry.outcome === "report-missing" || entry.outcome === "report-malformed" || mutation) {
      const code = mutation ?? (entry.outcome === "report-missing" ? "TN-REPORT-MISSING" : "TN-REPORT-MALFORMED");
      findings.push({ code, severity: "warning", rule: null, file, line: null, ...message(code, { path: file, kind: configured?.report ?? "" }) });
    }
    if (Reflect.get(entry, "x-sealed-error") === "TN-SEALED-DIRTY") {
      findings.push({
        code: "TN-SEALED-DIRTY",
        severity: "error",
        rule: null,
        file: null,
        line: null,
        ...message("TN-SEALED-DIRTY", { check: entry.name }),
      });
    }
  }
  return findings;
}

function localForge(decoded: BundleData): ForgeAdapter {
  const emptyPr = { number: 0, base: decoded.bundle.tested.base, head: decoded.bundle.tested.head, body: "" };
  return {
    getPullRequest: async () => emptyPr,
    findPullRequests: async () => [],
    latestRun: async () => null,
    downloadBundles: async () => ({ total: 1, missing: 0, bundles: [decoded] }),
    upsertCheckRun: async () => {},
  };
}

function memoryRecords(): RecordsStore {
  return {
    read: async () => ({ tip: null, files: {} }),
    write: async () => true,
  };
}

function localVerifyErrorFinding(error: unknown): Finding {
  const existing = errorFinding(error);
  if (existing) return existing;
  const detail = error instanceof Error && error.message ? error.message : String(error);
  if (error instanceof Error && typeof (error as { code?: unknown }).code === "number") {
    const words = message("TN-ENV-GIT-FAILED", { command: "git", detail });
    return fail("TN-ENV-GIT-FAILED", words.message, words.fix);
  }
  return fail(
    "TN-INTERNAL",
    `Local verification failed: ${detail}`,
    "Check repository configuration, test command, and local state, then re-run `tenet verify --local`.",
  );
}

async function runLocalVerify(context: VerifyCommandContext) {
  const cwd = context.cwd;
  try {
    const head = await gitOptional(["rev-parse", "--verify", "HEAD^{commit}"], cwd);
    if (!head) {
      const words = message("TN-ENV-NO-COMMIT");
      return { findings: [{ code: "TN-ENV-NO-COMMIT", severity: "error" as const, rule: null, file: null, line: null, ...words }], exitCode: 3 };
    }
    const branch = await localDefaultBranch(cwd);
    const base = await gitOptional(["merge-base", head, branch], cwd)
      ?? await gitOptional(["rev-parse", "--verify", `${branch}^{commit}`], cwd)
      ?? head;
    const work = typeof context.options["--work"] === "string" ? context.options["--work"] : undefined;
    if (context.options["--work"] !== undefined && !work) return usage("--work needs a value");
    if (work) {
      const identity = await selectedWork(cwd, work);
      refuseQuickPullRequestMutation(
        identity,
        context.options["--run-checks"] === true ? "verify --run-checks --local" : "verify --local",
      );
      const tracked = await git(["status", "--porcelain=v1", "-z", "--untracked-files=no"], { cwd });
      if (tracked) {
        const words = message("TN-WORK-STALE", {
          what: "Tracked files",
          when: "HEAD",
          expected: "clean",
          actual: "modified",
        });
        return {
          findings: [{ code: "TN-WORK-STALE", severity: "error", rule: null, file: null, line: null, ...words }],
          exitCode: 4,
        };
      }
    }
    const dirty = !work && Boolean(await git(["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd }));
    const previewCommit = work ? head : await workingTreePreviewCommit(cwd, head, context.now);
    const workingPolicy = await loadPolicy({ cwd });
    await verifyLock({ cwd });
    const hasBasePolicy = await git(["cat-file", "-e", `${base}:tenet.yaml`], { cwd }).then(() => true, () => false);
    const basePolicy = hasBasePolicy ? await loadPolicy({ cwd, ref: base }) : null;
    const checksPolicy = basePolicy ?? workingPolicy;
    const bundleDir = `.tenet/runs/local-preview-${process.pid}`;
    const localWorkflowFile = configuredWorkflowFile(checksPolicy.ci?.test_workflow ?? "Tenet tests");
    try {
      const bundleData = await runChecks(checksPolicy, {
        cwd,
        repository: "local/preview",
        ci: false,
        directory: bundleDir,
        tested: { commit: previewCommit, kind: "head", head: previewCommit, base },
        run: { id: "1", attempt: 1, workflow: checksPolicy.ci?.test_workflow ?? "Tenet tests", job: "local", index: 0 },
      }, deps);
      const decoded = decodeBundle(bundleData.files);
      const localDeps: VerifyDeps = {
        ...deps,
        policy: async (ref) => ref === base && basePolicy ? basePolicy : workingPolicy,
        verifyLock: async () => {},
      };
      const evaluated = await record({
        kind: "workflow_run",
        repository: "local/preview",
        base,
        run: {
          id: "1",
          attempt: 1,
          workflow: checksPolicy.ci?.test_workflow ?? "Tenet tests",
          ...(localWorkflowFile ? { path: localWorkflowFile } : {}),
          head: previewCommit,
          repository: "local/preview",
          startedAt: context.now().toISOString(),
        },
        pulls: [],
      }, localDeps, {
        cwd,
        version,
        now: context.now,
        render: renderCheckSummary,
        checkout: async () => ({ cwd, stale: false, close: async () => {} }),
        policyBlob: async (ref, dir) => basePolicy
          ? (await git(["rev-parse", `${ref}:tenet.yaml`], { cwd: dir })).trim()
          : (await git(["hash-object", "tenet.yaml"], { cwd: dir })).trim(),
        forge: localForge(decoded),
        records: memoryRecords(),
        producerSource: "local",
      });
      const card = { ...evaluated.card, "x-local-preview": true } as ProofCard;
      // CP-0062: the local preview has no records, so it cannot apply the automatic limits.
      const cardText = renderCard(card) + (autoTighten(checksPolicy)
        ? "\nautomatic health limits: judged only by the recorder; this preview uses the reviewed baseline\n" : "");
      const findings = checkFindings(bundleData.bundle, checksPolicy);
      if (dirty) {
        const words = message("TN-SUBJ-DIRTY", { command: "verify" });
        findings.unshift({ code: "TN-SUBJ-DIRTY", severity: "warning", rule: null, file: null, line: null, ...words });
      }
      const exitCode = bundleData.bundle.checks.some((entry) => entry.outcome !== "success") ? 1 : 0;
      const written: string[] = [];
      if (work) {
        const accepted = await latestAcceptedResult(work, { cwd, now: context.now });
        const policy = await loadPolicy({ cwd });
        const cardPath = `.tenet/runs/${work}/card.json`;
        const absoluteCard = path.join(cwd, ...cardPath.split("/"));
        await mkdir(path.dirname(absoluteCard), { recursive: true });
        await writeFile(absoluteCard, JSON.stringify({
          schema_version: 1,
          work,
          result: { id: accepted.id, digest: accepted.digest },
          tested_revision: head,
          subject: await subject(head, { records_dir: policy.paths.records }, { cwd }),
          card,
        }, null, 2) + "\n");
        written.push(cardPath);
        const hintsPath = await recordFixHints(cwd, (await selectedWork(cwd, work)).packet.id, checksPolicy, decoded);
        if (hintsPath) written.push(hintsPath);
      }
      if (context.json) {
        return {
          result: { card, markdown: cardText, conclusion: evaluated.conclusion, bundle: bundleData.bundle, written },
          findings, exitCode,
        };
      }
      return { value: cardText.trimEnd(), findings, exitCode };
    } finally {
      await rm(path.join(cwd, ...bundleDir.split("/")), { recursive: true, force: true }).catch(() => {});
    }
  } catch (error) {
    return { findings: [localVerifyErrorFinding(error)] };
  }
}

function openGitHubForge(
  repository: string,
  token: string,
): { forge: GitHubForge } | { refusal: { findings: Finding[]; exitCode: number } } {
  try {
    return { forge: new GitHubForge(repository, githubRequest(token, process.env.GITHUB_API_URL)) };
  } catch (error) {
    return { refusal: usage(error instanceof Error ? error.message : "invalid GitHub API endpoint") };
  }
}

async function lifecycleRecorder(
  delivery: NonNullable<ReturnType<typeof lifecycleDelivery>>,
  event: Record<string, unknown>,
  token: string,
  context: VerifyCommandContext,
) {
  const { cwd } = context;
  const repository = required(process.env.GITHUB_REPOSITORY);
  if (delivery.repository !== repository) throw new Error("CI event repository differs from the current repository");
  const base = oid(object(object(event.pull_request).base).sha);
  try { await git(["cat-file", "-e", base + "^{commit}"], { cwd }); }
  catch { await git(["fetch", "--no-tags", "--filter=blob:none", "origin", base], { cwd }); }
  const policy = await loadPolicy({ cwd, ref: base });
  await verifyLock({ cwd, ref: base });
  const opened = openGitHubForge(repository, token);
  if ("refusal" in opened) return opened.refusal;
  const get = opened.forge;
  const current = await get.getPullRequest(delivery.pr);
  const packFile = policy.kit_path ? await git(["show", base + ":" + policy.kit_path.replaceAll("\\", "/") + "/packs/minimal/pack.yaml"], { cwd })
    : await readFile(new URL("../../kit/packs/minimal/pack.yaml", import.meta.url), "utf8");
  const doc = parseDocument(packFile, { uniqueKeys: true });
  if (doc.errors.length) throw new Error("invalid target pack");
  const pack: unknown = doc.toJS({ maxAliasCount: 100 });
  if (!validate("pack", pack).ok) throw new Error("invalid target pack");
  try {
    const result = await recordForgeEvent({
      delivery, pack: pack as LifecyclePack, store: new GitRecords(cwd), now: context.now,
      current: { head_sha: current.head, ...(current.updatedAt ? { time: current.updatedAt } : {}) },
    });
    return { value: result };
  } catch (error) {
    if (!(error instanceof ForgeRecordsNotKept)) throw error;
    const failure = policy.level === "verify" || policy.level === "assure";
    return {
      value: { conclusion: failure ? "failure" : "neutral", wrote: false, degraded: ["results not kept"] },
      exitCode: failure ? 1 : 0,
    };
  }
}


async function decisionRecorder(
  parsed: Extract<VerifyEvent, { kind: "workflow_run" }>,
  forge: GitHubForge,
  records: GitRecords,
  context: VerifyCommandContext,
) {
  const capturePath = process.env.TENET_DECISION_CAPTURE_PATH;
  if (!capturePath) return { value: { decision: null, degraded: ["decision needed"] } };
  let capture: unknown;
  try {
    const bytes = await readFile(capturePath);
    if (bytes.byteLength > 2_000_000) throw new Error("decision capture exceeds size limit");
    capture = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return { value: { decision: null, degraded: ["decision needed"] } };
  }
  const captured = await forge.decisionCapture(parsed.run, capture).catch(() => null);
  if (!captured) return { value: { decision: null, degraded: ["decision needed"] } };
  const pr = await forge.getPullRequest(captured.number);
  const delegationPolicy = await loadPolicy({ cwd: context.cwd, ref: pr.base }).catch(() => undefined);
  const policyDigest = await policyDigestAt(context.cwd, pr.base);
  const latestPath = "proof/pr-" + pr.number + "/latest";
  const { files } = await records.read([latestPath]);
  let evaluation_id = "";
  if (files[latestPath]) {
    const latest = readProofRecord(latestPath, Buffer.from(files[latestPath]));
    evaluation_id = required(object(latest.data).evaluation_id);
  }
  const level = await loadPolicy({ cwd: context.cwd, ref: pr.base }).then(requestedLevel, () => "assure");
  // A change that turns `assure` on is already checked as one: every commit of it needs a linked account.
  const everyAccount = level === "assure" ||
    await loadPolicy({ cwd: context.cwd, ref: pr.head }).then((policy) => requestedLevel(policy) === "assure", () => false);
  const outcome = await persistDecisionAnswer({
    pr: pr.number, event: captured.event, current: { evaluation_id, commit: pr.head }, store: records,
    level, policyDigest,
    ...(delegationPolicy ? { delegation: { policy: delegationPolicy, policyDigest, pr, committers: () => forge.pullRequestCommitters?.(pr.number, everyAccount).then((value) => value ?? [],
      (error) => { if (everyAccount) return []; throw error; }) ?? Promise.resolve([]) } } : {}),
    // At `assure` every answer, not only a signed one, is checked against who wrote the change.
    ...(level === "assure" || captured.event.kind === "issue_comment" && isSignReply(captured.event.body) ? {
      committers: await forge.pullRequestCommitters?.(pr.number, everyAccount).catch(() => null) ?? null,
      bots: decisionBotAccounts(await loadPolicy({ cwd: context.cwd, ref: pr.base }).catch(() => null)),
    } : {}),
  });
  const { decision, findings } = outcome.result;
  if (!outcome.kept) {
    const policy = await loadPolicy({ cwd: context.cwd, ref: pr.base }).catch(() => null);
    const failure = findings.some(({ severity }) => severity === "error") ||
      !policy || policy.level === "verify" || policy.level === "assure";
    return {
      value: { decision: null, wrote: false, conclusion: failure ? "failure" : "neutral", degraded: ["results not kept"] },
      findings, exitCode: failure ? 1 : 0,
    };
  }
  // An answer can change the card: the same head is evaluated again, signed and kept like a test run's result.
  const answeredPolicy = await loadPolicy({ cwd: context.cwd, ref: pr.base }).catch(() => undefined);
  if (needsRecheck(captured.event, decision, answeredPolicy, pr)) {
    const signingKey = signingKeyFromEnvironment(process.env);
    await record({ kind: "edited", repository: parsed.repository, number: pr.number, recheck: parsed.run.id }, deps, {
      cwd: context.cwd, now: context.now, version, render: renderCheckSummary, forge, records,
      evidence: new GitEvidence(context.cwd),
      ...(process.env.TENET_RECORDS_ONLY === "1" ? { publishCheck: false } : {}),
      ...(signingKey ? { signingKey } : {}),
    });
  }
  return {
    value: { decision, observation: outcome.result.observation, wrote: true },
    findings, exitCode: findings.some(({ severity }) => severity === "error") ? 1 : 0,
  };
}

async function verify(context: VerifyCommandContext) {
  const modes = ["run-checks", "bundle", "record", "local"].filter(
    (flag) => context.options[`--${flag}`] === true,
  );
  const local = context.options["--local"] === true;
  const validModes = local
    ? modes.every((mode) => mode === "local" || mode === "run-checks") &&
      context.options["--bundle"] !== true && context.options["--record"] !== true
    : modes.length === 1;
  if (!validModes || context.args.length) return usage("choose exactly one of --local (optionally with --run-checks), --bundle, --record, or standalone --run-checks");
  if (local) return runLocalVerify(context);
  let event: Record<string, unknown>;
  try {
    event = object(JSON.parse(await readFile(required(process.env.GITHUB_EVENT_PATH), "utf8")));
  } catch { return usage("provide a readable CI event file"); }
  const cwd = context.cwd;
  if (modes[0] === "record") {
    let parsed: VerifyEvent;
    let lifecycle: ReturnType<typeof lifecycleDelivery> = null;
    try {
      if (process.env.GITHUB_EVENT_NAME === "pull_request_target") lifecycle = lifecycleDelivery(event, process.env);
      if (lifecycle === null) parsed = recorderEvent(event, process.env);
      else {
        const token = process.env.TENET_GITHUB_TOKEN ?? process.env.GITHUB_TOKEN;
        if (!token) return usage("provide the recorder's GitHub token");
        return lifecycleRecorder(lifecycle, event, token, context);
      }
    } catch (error) { return usage(error instanceof Error ? error.message : "invalid recorder event"); }
    if (parsed.kind === "workflow_run" && parsed.run.event !== "merge_group" && !parsed.base && !parsed.policyBase) {
      parsed = {
        ...parsed,
        policyBase: oid((await git(["rev-parse", "HEAD^{commit}"], { cwd: context.cwd })).trim()),
      };
    }
    const token = process.env.TENET_GITHUB_TOKEN ?? process.env.GITHUB_TOKEN;
    if (!token) return usage("provide the recorder's GitHub token");
    const opened = openGitHubForge(parsed.repository, token);
    if ("refusal" in opened) return opened.refusal;
    const forge = opened.forge;
    const records = new GitRecords(cwd);
    if (parsed.kind === "workflow_run" && parsed.run.workflow === "Tenet decision capture") {
      return decisionRecorder(parsed, forge, records, context);
    }
    const signingKey = signingKeyFromEnvironment(process.env);
    try {
      const result = await record(parsed, deps, {
        cwd, now: context.now, version, render: renderCheckSummary,
        forge, records,
        evidence: new GitEvidence(cwd),
        ...(process.env.TENET_RECORDS_ONLY === "1" ? { publishCheck: false } : {}),
        ...(signingKey ? { signingKey } : {}),
      });
      return {
        value: { evaluation_id: result.card.evaluation_id, conclusion: result.conclusion, wrote: result.wrote },
        ...(result.wrote ? {} : {
          findings: [{ ...message("TN-RECORD-NOT-KEPT", {}),
            code: "TN-RECORD-NOT-KEPT",
            severity: "error" as const,
            rule: null,
            file: null,
            line: null,
          }],
          exitCode: 1,
        }),
      };
    } catch (error) {
      if (error instanceof MergeGroupRefusal) return usage(error.message);
      if (!(error instanceof StaleRecorderDelivery)) throw error;
      return {
        value: { evaluation_id: null, conclusion: "neutral", wrote: false },
        findings: [error.finding],
      };
    }
  }

  let options: RunChecksOptions;
  try { options = await producerOptions(event, process.env, cwd); }
  catch (error) { return usage(error instanceof Error ? error.message : "invalid test job event"); }
  try { await git(["cat-file", "-e", `${options.tested.base}^{commit}`], { cwd }); }
  catch { await git(["fetch", "--no-tags", "--filter=blob:none", "origin", options.tested.base], { cwd }); }
  const policy = await loadPolicy({ cwd, ref: options.tested.base });
  await verifyLock({ cwd, ref: options.tested.base });
  if (options.pr !== undefined && (policy.level === "observe" || policy.level === "protect")) {
    const proposal = await loadPolicy({ cwd, ref: options.tested.commit }).catch(() => undefined);
    if (proposal?.checks) options.proposed = proposal.checks;
  }
  const result = await (modes[0] === "run-checks" ? runChecks : bundleExisting)(policy, options, deps);
  const findings = checkFindings(result.bundle, policy, options.proposed);
  const mapped = policy.health ? await mapDiff(options.tested.base, options.tested.commit, cwd).catch(() => undefined) : undefined;
  const mandatory = requiredHealthChecks(policy, healthAreaDefinitions(policy), mapped?.changes, laneHealthChecks(policy));
  const failed = result.bundle.checks.some((check) => check.outcome !== "success" &&
    (!check["x-report-kind"] || !isHealthFormat(check["x-report-kind"]) || mandatory.has(check.name)));
  return { value: result.bundle, findings, exitCode: failed ? 1 : 0 };
}

export const verifyCommand = {
  ...commandHelp.verify,
  network: (options: Record<string, string | boolean | string[]>) => options["--local"] !== true,
  handler: verify,
};
