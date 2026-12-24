import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { jcs, sha256 } from "@vedprakash-m/tenet";
import { selectAdapter } from "./adapters/index.js";
import { loadConfig } from "./config.js";
import { HostLaunchStoppedError, RunnerError } from "./errors.js";
import { isMissingPath, pathExists, writeJsonAtomic } from "./io.js";
import { loadPostMergeInput, recordsPath } from "./post-merge-input.js";
import type { ToolResult } from "./tools.js";
import type { Adapter, AdapterName } from "./types.js";

type Claim = { id: string; class: string; [key: string]: unknown };
type PromiseClaim = { id: string; scope: unknown; provingCases: string[]; [key: string]: unknown };
type Assignment = {
  work: string; station: string; step: string; attempt: number; card: string;
  inputs: Array<{ name: string; source: string; trust: string; hash: string }>;
  allowed_paths: string[]; budget_tokens: number; deadline: string;
  "x-post-merge": { claim: Claim | PromiseClaim; evidence: unknown[]; subject: string; testedSubject?: string };
};
type Dispatch = { key: string; work: string; packet?: string; claim: string; reason: string; subject: string; testedSubject?: string;
  assignment: Assignment; inputs: Assignment["inputs"]; policyRevision?: string };
type Wait = { key: string; work?: string; claim?: string; reason: string; at?: string; detail?: string };
export type PostMergeInput = {
  repository: string; defaultBranch: string; commit: string; firstParent: string; at: string; policyRevision?: string;
  integration?: { commit: string; firstParent: string; work: string[]; testedCommit?: string; source: "signed";
    repository: string; defaultBranch: string; evaluationId: string; trusted: boolean; subjectRelation?: "same-tree";
    testedTree?: string; integrationTree?: string };
  work: Array<{ id: string; builder?: string; verifier?: string; claims: Claim[]; promises: PromiseClaim[];
    definition?: { path: string; digest: string; packet?: string } }>;
  changes: { paths?: string[]; areas?: string[] }; evidence: Array<{ id: string; [key: string]: unknown }>;
  receipts: string[]; hostAvailable?: boolean;
};
type Plan = { dispatches: Dispatch[]; waiting: Wait[]; abstained: Array<{ work: string; claim: string; reason: string }> };
type Receipt = { key: string; state: "claimed" | "launched" | "accepted" | "failed"; runId?: string; report?: string };
type Report = { key: string; work: string; claim: string; reason: string; subject: string; testedSubject?: string;
  status: string; citations: string[]; summary: unknown; proposed_events: unknown[]; assignment_digest: string; at: string };
export type PostMergeResult = Plan & { commit: string; reports: string[]; next: string; failed: boolean };
type Options = { cwd: string; commit: string; now?: () => Date; propose?: boolean; adapter?: Adapter; adapterName?: AdapterName;
  allowUntested?: boolean; input?: () => Promise<PostMergeInput>; afterClaim?: () => Promise<void>;
  proposeReport?: (input: { cwd: string; work: string; packet?: string; report: string; branch: string; commit: string }) => Promise<string> };

const revision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const statuses = new Set(["recovered", "partial", "no-change", "insufficient-exposure", "unknown", "held", "defeated", "abstain"]);
const safeKey = (key: string) => {
  if (!/^sha256:[a-f0-9]{64}$/.test(key)) throw new Error(`Invalid post-merge dispatch key: ${key}`);
  return key.slice(7);
};
const paths = (cwd: string, key: string) => ({
  receipt: path.join(cwd, ".tenet", "runner", "post-merge", "receipts", safeKey(key) + ".json"),
  report: path.join(cwd, ".tenet", "runner", "post-merge", "reports", safeKey(key) + ".json"),
});
const pendingPath = (cwd: string, commit: string) => path.join(cwd, ".tenet", "runner", "post-merge", "pending", commit + ".json");

async function planner(): Promise<(input: PostMergeInput) => Plan> {
  const require = createRequire(import.meta.url);
  const entry = require.resolve("@vedprakash-m/tenet");
  const module = await import(pathToFileURL(path.join(path.dirname(entry), "verify", "post-merge.js")).href) as
    { planPostMerge?: (input: PostMergeInput) => Plan };
  if (typeof module.planPostMerge !== "function") throw new Error("The installed Tenet core has no post-merge planner.");
  return module.planPostMerge;
}

function kitFiles(): { card: string; skill: string } {
  const entry = createRequire(import.meta.url).resolve("@vedprakash-m/tenet");
  const kit = path.join(path.dirname(path.dirname(entry)), "kit");
  return { card: path.join(kit, "agents", "verifier.md"), skill: path.join(kit, "skills", "stop-and-escalate", "SKILL.md") };
}

function hostEnvironment(adapter: AdapterName): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const name of Object.keys(process.env)) {
    if (/TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL|ASKPASS|AUTH_SOCK|PAT$/i.test(name) &&
        !(adapter === "claude-code" && ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"].includes(name)))
      environment[name] = undefined;
  }
  for (const name of ["GITHUB_REPOSITORY", "GITHUB_REF", "GITHUB_SHA", "GITHUB_WORKSPACE", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"])
    if (name in process.env) environment[name] = undefined;
  if (process.env.TENET_POST_MERGE_HOST_TOKEN) {
    environment.GH_TOKEN = process.env.TENET_POST_MERGE_HOST_TOKEN;
    environment.TENET_POST_MERGE_HOST_TOKEN = undefined;
  }
  return environment;
}

async function receiptAt(filename: string): Promise<Receipt | undefined> {
  try { return JSON.parse(await readFile(filename, "utf8")) as Receipt; }
  catch (error) { if (isMissingPath(error)) return undefined; throw error; }
}

function digest(value: unknown): string {
  return "sha256:" + sha256(jcs(value));
}

function reportFor(dispatch: Dispatch, output: Awaited<ReturnType<Adapter["result"]>>, at: string): Report {
  if (output.outputs.length) throw new Error("The verifier is read-only; its host returned written outputs.");
  const summary = output.summary && typeof output.summary === "object" && !Array.isArray(output.summary)
    ? output.summary as Record<string, unknown> : {};
  const evidence = new Set(dispatch.assignment["x-post-merge"].evidence.map((entry) =>
    entry && typeof entry === "object" && "id" in entry ? String(entry.id) : ""));
  if (typeof summary.status !== "string" || !statuses.has(summary.status) ||
      !Array.isArray(summary.citations) || summary.citations.some((entry) => typeof entry !== "string") ||
      (summary.actions !== undefined && (!Array.isArray(summary.actions) ||
        summary.actions.some((entry) => entry !== "abstain" && entry !== "report"))) ||
      summary.citations.some((entry) => !evidence.has(entry))) {
    throw new Error("The verifier returned an invalid status, citation or action.");
  }
  return { key: dispatch.key, work: dispatch.work, claim: dispatch.claim, reason: dispatch.reason, subject: dispatch.subject,
    ...(dispatch.testedSubject ? { testedSubject: dispatch.testedSubject } : {}),
    status: summary.status, citations: summary.citations as string[], summary,
    proposed_events: output.proposed_events ?? [], assignment_digest: digest(dispatch.assignment), at };
}

async function claimReceipt(filename: string, key: string): Promise<boolean> {
  try {
    await writeJsonAtomic(filename, { key, state: "claimed" } satisfies Receipt, "exclusive");
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

async function acceptedReport(filename: string): Promise<boolean> {
  if (!(await pathExists(filename))) return false;
  const raw: unknown = JSON.parse(await readFile(filename, "utf8"));
  return !!raw && typeof raw === "object" && "key" in raw && typeof raw.key === "string";
}

export async function proposeReport(input: { cwd: string; work: string; packet?: string; report: string; branch: string; commit: string },
  tools?: { git: (cwd: string, args: string[], allowFailure?: boolean) => Promise<ToolResult>;
    gh: (cwd: string, args: string[], allowFailure?: boolean) => Promise<ToolResult> }): Promise<string> {
  const { git, gh } = tools ?? await import("./tools.js");
  const packet = input.packet ?? input.work;
  if (!/^CP-[0-9A-HJKMNP-TV-Z]{4,52}$/.test(packet)) return input.report;
  const policy = await git(input.cwd, ["show", `${input.commit}:tenet.yaml`], true);
  const core = createRequire(import.meta.url);
  const sdk = core.resolve("@vedprakash-m/tenet");
  const yaml = createRequire(sdk)("yaml") as { parse: (value: string) => unknown };
  const parsed: unknown = policy.code === 0 ? yaml.parse(policy.stdout) : {};
  const root = recordsPath(parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {});
  const packetRoot = root === "." ? "packets" : `${root}/packets`;
  const tree = await git(input.cwd, ["ls-tree", "-d", "--name-only", `${input.commit}:${packetRoot}`]);
  const folder = tree.stdout.split(/\r?\n/).find((entry) => entry.startsWith(packet + "-"));
  if (!folder) throw new RunnerError("TN-WORK-STALE", `The packet for ${packet} was not found at the integration.`, { exitCode: 4 });
  const key = path.basename(input.report, ".json");
  const branch = `tenet/${packet.toLowerCase()}-verifier`;
  const directory = path.join(input.cwd, ".tenet", "runner", "post-merge", "worktrees", key + "-propose");
  await mkdir(path.dirname(directory), { recursive: true });
  if (!(await pathExists(directory))) await git(input.cwd, ["worktree", "add", "--detach", directory, input.commit]);
  const current = await git(directory, ["branch", "--show-current"], true);
  if (current.stdout.trim() !== branch) {
    const exists = await git(input.cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], true);
    if (exists.code === 0) await git(directory, ["checkout", branch]);
    else await git(directory, ["checkout", "-b", branch]);
  }
  const target = path.join(directory, ...packetRoot.split("/"), folder, "evidence", "post-merge", key + ".json");
  await mkdir(path.dirname(target), { recursive: true });
  const report: unknown = JSON.parse(await readFile(input.report, "utf8"));
  await writeJsonAtomic(target, report);
  const relative = path.relative(directory, target).replaceAll(path.sep, "/");
  await git(directory, ["add", "--", relative]);
  const changed = await git(directory, ["diff", "--cached", "--quiet"], true);
  if (changed.code !== 0) await git(directory, ["commit", "-m", `Verifier report for ${input.work}`]);
  await git(directory, ["push", "origin", branch]);
  const existing = await gh(directory, ["pr", "list", "--head", branch, "--base", input.branch, "--state", "open", "--json", "number,url"]);
  const rows = JSON.parse(existing.stdout) as Array<{ number: number; url: string }>;
  const first = rows[0];
  if (first) return first.url;
  const opened = await gh(directory, ["pr", "create", "--draft", "--base", input.branch, "--head", branch,
    "--title", `Verifier report for ${input.work}`, "--body", "Automatic verifier report; the recorder remains the authority."]);
  return opened.stdout.trim();
}

export async function verifyPostMerge(options: Options): Promise<PostMergeResult> {
  if (!revision.test(options.commit)) throw new RunnerError("TN-USAGE-RUNNER", "Pass a full merge commit after --merge.", { exitCode: 2 });
  const now = (options.now?.() ?? new Date()).toISOString().replace(/\.\d{3}Z$/, "Z");
  const cwd = options.cwd;
  await writeJsonAtomic(pendingPath(cwd, options.commit), { commit: options.commit, at: now }, "exclusive").catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  });
  const input = options.input ? await options.input() : await loadPostMergeInput(cwd, options.commit, now);
  const plan = (await planner())(input);
  const result: PostMergeResult = { ...plan, commit: options.commit, reports: [], next: "No report to propose.", failed: false };
  if (!plan.dispatches.length) {
    if (plan.waiting.length) result.next = `Waiting: ${plan.waiting.map((entry) => entry.reason).join(", ")}. Rerun the project workflow when its inputs are available.`;
    if (plan.abstained.length) result.next = "The verifier abstained; builder identity is unknown or is also the verifier.";
    if (!plan.waiting.length && !plan.abstained.some((entry) => entry.reason === "unknown-builder"))
      await rm(pendingPath(cwd, options.commit), { force: true });
    return result;
  }
  let adapter = options.adapter;
  if (!adapter && !options.propose) {
    const loaded = await loadConfig(cwd);
    try { adapter = (await selectAdapter(loaded.config, options.adapterName, options.allowUntested ?? false)).adapter; }
    catch (error) {
      if (error instanceof RunnerError && ["TN-ENV-ADAPTER-MISSING", "TN-ENV-ADAPTER-UNTESTED"].includes(error.code)) {
        result.waiting.push(...plan.dispatches.map((entry) => ({ key: entry.key, work: entry.work, claim: entry.claim,
          reason: "waiting-host", detail: error.message })));
        result.dispatches = [];
        result.next = error.fix;
        return result;
      }
      throw error;
    }
  }
  for (const dispatch of plan.dispatches) {
    const files = paths(cwd, dispatch.key);
    const prior = await receiptAt(files.receipt);
    if (prior?.state === "accepted" && await acceptedReport(files.report)) {
      result.reports.push(files.report);
      if (options.propose && (!/^pr-[1-9]\d*$/.test(dispatch.work) || dispatch.packet)) {
        const proposed = options.proposeReport ?? proposeReport;
        result.next = await proposed({ cwd, work: dispatch.work, ...(dispatch.packet ? { packet: dispatch.packet } : {}),
          report: files.report, branch: input.defaultBranch, commit: options.commit });
      }
      continue;
    }
    if (prior?.state === "failed") { result.failed = true; continue; }
    if (options.propose) {
      result.next = /^pr-[1-9]\d*$/.test(dispatch.work) && !dispatch.packet ? "Quick pull-request work gets a report file only."
        : "Run without --propose first; an accepted report is required before a separate proposal invocation.";
      continue;
    }
    if (!adapter) continue;
    if (prior?.state === "claimed" && !prior.runId) {
      result.waiting.push({ key: dispatch.key, work: dispatch.work, claim: dispatch.claim, reason: "waiting-host",
        detail: "A prior launch is uncertain; no second launch was started." });
      continue;
    }
    if (!prior && !(await claimReceipt(files.receipt, dispatch.key))) {
      result.waiting.push({ key: dispatch.key, work: dispatch.work, claim: dispatch.claim, reason: "waiting-host",
        detail: "Another runner claimed this dispatch." });
      continue;
    }
    if (options.afterClaim) {
      try { await options.afterClaim(); }
      catch {
        result.waiting.push({ key: dispatch.key, work: dispatch.work, claim: dispatch.claim, reason: "waiting-host",
          detail: "A prior launch is uncertain; no second launch was started." });
        continue;
      }
    }
    let runId = prior?.runId;
    if (!runId) {
      const assignment = path.join(path.dirname(files.receipt), safeKey(dispatch.key) + "-assignment.json");
      await writeJsonAtomic(assignment, dispatch.assignment);
      let workdir = cwd;
      if (!options.input) {
        workdir = path.join(cwd, ".tenet", "runner", "post-merge", "worktrees", safeKey(dispatch.key) + "-read");
        if (!(await pathExists(workdir))) {
          const { git } = await import("./tools.js");
          await mkdir(path.dirname(workdir), { recursive: true });
          await git(cwd, ["worktree", "add", "--detach", workdir, options.commit]);
        }
      }
      try {
        const kit = kitFiles();
        const start = await adapter.start({ attempt: 1, workdir, card: kit.card, skill: kit.skill, assignment_path: assignment,
          timeout_minutes: 30, budget_tokens: 20_000, keep_transcript: false, environment: hostEnvironment(adapter.name),
          log_path: path.join(path.dirname(files.receipt), safeKey(dispatch.key) + ".log") });
        runId = start.run_id;
      } catch (error) {
        if (error instanceof HostLaunchStoppedError) {
          await writeJsonAtomic(files.receipt, { key: dispatch.key, state: "failed" } satisfies Receipt);
          result.failed = true;
          continue;
        }
        result.waiting.push({ key: dispatch.key, work: dispatch.work, claim: dispatch.claim, reason: "waiting-host",
          detail: "Host launch could not be confirmed; no second launch was started." });
        continue;
      }
      await writeJsonAtomic(files.receipt, { key: dispatch.key, state: "launched", runId } satisfies Receipt);
    }
    let state = await adapter.status(runId);
    const until = Date.now() + 30 * 60_000;
    while (state.state === "running" && Date.now() < until) { await delay(250); state = await adapter.status(runId); }
    if (state.state === "running") {
      result.waiting.push({ key: dispatch.key, work: dispatch.work, claim: dispatch.claim, reason: "waiting-host",
        detail: "The host is still running." });
      continue;
    }
    if (state.state !== "done" || state.exit_code !== 0) {
      await writeJsonAtomic(files.receipt, { key: dispatch.key, state: "failed", runId } satisfies Receipt);
      result.failed = true;
      continue;
    }
    const report = reportFor(dispatch, await adapter.result(runId), now);
    await writeJsonAtomic(files.report, report);
    await writeJsonAtomic(files.receipt, { key: dispatch.key, state: "accepted", runId, report: files.report } satisfies Receipt);
    result.reports.push(files.report);
  }
  if (result.reports.length && !options.propose) {
    result.next = result.reports.length && plan.dispatches.some((entry) => !/^pr-[1-9]\d*$/.test(entry.work) || entry.packet)
      ? "Report written. Run tenet-runner verify --merge <commit> --propose to open a report pull request."
      : "Report written. Quick pull-request work gets a report file only.";
  } else if (result.reports.length && options.propose && !result.next) {
    result.next = "Report written. Quick pull-request work gets a report file only.";
  }
  if (result.reports.length && options.propose && plan.dispatches.every((entry) => /^pr-[1-9]\d*$/.test(entry.work) && !entry.packet)) {
    result.next = "Report written. Quick pull-request work gets a report file only.";
  }
  if (!result.waiting.length && (result.reports.length || result.failed))
    await rm(pendingPath(cwd, options.commit), { force: true });
  return result;
}

export async function verifyPending(options: Omit<Options, "commit">): Promise<{ commits: string[]; results: PostMergeResult[]; failed: boolean }> {
  const directory = path.dirname(pendingPath(options.cwd, "a".repeat(40)));
  const entries = await readdir(directory).catch((error: unknown) => {
    if (isMissingPath(error)) return [];
    throw error;
  });
  const commits = entries.filter((entry) => revision.test(entry.slice(0, -5)) && entry.endsWith(".json")).map((entry) => entry.slice(0, -5)).sort();
  const results: PostMergeResult[] = [];
  for (const commit of commits) results.push(await verifyPostMerge({ ...options, commit }));
  return { commits, results, failed: results.some((entry) => entry.failed) };
}
