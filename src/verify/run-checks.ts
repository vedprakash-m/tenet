import { spawn, spawnSync } from "node:child_process";
import { mkdir, readFile, lstat, writeFile } from "node:fs/promises";
import path from "node:path";
import { confine } from "../core/fs.js";
import { git } from "../core/git.js";
import { sha256 } from "../core/hash.js";
import type { Policy } from "../policy/index.js";
import { isHealthFormat, readHealthReport } from "../reports/health.js";
import { mutationReport } from "./mutation-evidence.js";
import { superviseHealthCheck, type SupervisionCommand, type SupervisionScope } from "./health-supervision.js";
import {
  bundleLimit, parseBundledReport, safeEntry, writeBundle,
  type BundleData, type CheckEntry, type CommandRun, type ReportKind, type VerificationBundle, type VerifyDeps,
} from "./bundle.js";

type Production = {
  cwd: string;
  run: VerificationBundle["run"];
  tested: VerificationBundle["tested"];
  repository: string;
  pr?: number;
  proposed?: Policy["checks"];
  directory?: string;
  ci?: boolean;
  outcome?: "success" | "failure" | "cancelled" | "skipped";
  elapsed?: () => number;
  candidate_id?: string;
  candidate_ref?: string;
  member_work?: string[];
  sealed?: boolean;
  health_supervision?: Record<string, { scope: SupervisionScope; command: SupervisionCommand; executable_sha256: string; config_sha256: string; expected_edge_digest?: string }>;
};

const extensions: Record<ReportKind, string> = {
  junit: "xml", ctrf: "json", "go-test-json": "json", "jest-json": "json", none: "txt",
  "tenet-health-json": "json", sarif: "sarif", lcov: "lcov", cobertura: "xml", mutation: "json",
};

export async function sealedSubject(cwd: string): Promise<{ digest: string; dirty: boolean }> {
  const tree = (await git(["rev-parse", "HEAD^{tree}"], { cwd })).trim();
  const status = await git(["status", "--porcelain=v1", "-z", "--untracked-files=no"], { cwd });
  const patch = await git(["diff", "--binary", "--no-ext-diff", "HEAD", "--"], { cwd });
  return {
    digest: sha256(Buffer.from(`${tree}\0${status}\0${patch}`, "utf8")),
    dirty: status.length > 0,
  };
}

/** How long a stopped check may take to close its output before Tenet stops waiting for it. */
const closeGraceMs = 5_000;

export function executeCommand(
  command: string,
  options: { cwd: string; timeoutMs: number; ci: boolean },
): Promise<CommandRun> {
  const bash = options.ci || process.platform !== "win32" || spawnSync("bash", ["--version"], { stdio: "ignore" }).status === 0;
  const program = bash ? "bash" : process.env.ComSpec ?? "cmd.exe";
  const args = bash ? ["-eo", "pipefail", "-c", command] : ["/d", "/s", "/c", `"${command}"`];
  return new Promise((resolve, reject) => {
    const detached = process.platform !== "win32";
    const child = spawn(program, args, {
      cwd: options.cwd,
      detached,
      stdio: ["ignore", "pipe", "inherit"],
      windowsHide: true,
      env: { ...process.env, TENET_SEALED: undefined },
      ...(bash ? {} : { windowsVerbatimArguments: true }),
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let timedOut = false;
    let oversized = false;
    let giveUp: NodeJS.Timeout | undefined;
    function finish(code: number | null): void {
      clearTimeout(timer);
      clearTimeout(giveUp);
      if (oversized) reject(new Error("check output exceeds 50 MB"));
      else resolve({ exitCode: code, stdout: Buffer.concat(chunks), timedOut });
    }
    function stop(): void {
      if (child.pid === undefined) return;
      // A program the check left behind can keep the output open, and then "close" never comes.
      giveUp ??= setTimeout(() => {
        child.stdout.destroy();
        child.unref();
        finish(child.exitCode);
      }, closeGraceMs);
      if (detached) {
        try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill(); }
      } else {
        spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true, timeout: 10_000 });
        child.kill();
      }
    }
    const timer = setTimeout(() => { timedOut = true; stop(); }, options.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > bundleLimit) { oversized = true; stop(); }
      else chunks.push(chunk);
    });
    child.once("error", (error) => { clearTimeout(timer); clearTimeout(giveUp); reject(error); });
    child.once("close", finish);
  });
}

async function produce(policy: Policy, options: Production, deps: VerifyDeps, execute: boolean): Promise<BundleData> {
  const directory = await confine(options.directory ?? "tenet-bundle", options.cwd);
  await mkdir(await confine(".tenet/reports", options.cwd), { recursive: true });
  const clock = options.elapsed ?? (() => performance.now());
  const checks = new Map(Object.entries(policy.checks ?? {}).map(([name, check]) => [name, { check, proposed: false, proposedCommand: false }]));
  if (policy.level === "observe" || policy.level === "protect") {
    for (const [name, check] of Object.entries(options.proposed ?? {})) {
      const pinned = checks.get(name);
      if (!pinned) checks.set(name, { check, proposed: true, proposedCommand: false });
      else if (pinned.check.run !== check.run ||
        JSON.stringify(pinned.check.setup ?? []) !== JSON.stringify(check.setup ?? [])) {
        pinned.proposedCommand = true;
      }
    }
  }
  const entries: CheckEntry[] = [];
  const files = new Map<string, Buffer>();
  for (const [name, { check, proposed, proposedCommand }] of checks) {
    if (!/^[A-Za-z0-9_.-]+$/.test(name) || name === "." || name === "..") throw new Error("invalid check name");
    const kind = check.report;
    const ext = extensions[kind];
    const reportPath = await confine(check.report_path ?? `.tenet/reports/${name}.${ext}`, options.cwd);
    const start = clock();
    let outcome: string = options.outcome ?? "success";
    let exit: number | null = options.outcome === "success" ? 0 : options.outcome === "failure" ? 1 : null;
    let stdout: Buffer | undefined;
    let report: Buffer | undefined;
    let healthMetadata: Pick<CheckEntry, "config_digest" | "complete" | "missing_metadata"> = {};
    let mutationDiagnostic: CheckEntry["x-mutation-diagnostic"];
    let oversizedMutation = false;
    const protection = options.health_supervision?.[name];
    let runnerReceipt: Awaited<ReturnType<typeof superviseHealthCheck>>["runner_receipt"] = null;
    const sealed = options.sealed === true || process.env.TENET_SEALED === "1";
    const subjectBefore = execute && sealed ? await sealedSubject(options.cwd) : undefined;
    let subjectAfter = subjectBefore;
    let sealedDirty = subjectBefore?.dirty ?? false;
    if (execute && protection) {
      if (check.tool?.name.toLowerCase() !== "tenet") {
        outcome = "inconclusive";
        exit = 1;
        healthMetadata = { complete: null, missing_metadata: ["runner_receipt"] };
      } else {
        const supervised = await (deps.healthSupervisor ?? superviseHealthCheck)(protection.scope, protection.command, {
          cwd: options.cwd, timeout_ms: (check.timeout_minutes ?? 30) * 60_000,
          binding: { repository: options.repository, run_id: options.run.id, attempt: options.run.attempt, check: name, slot: "report",
            tested_commit: options.tested.commit, base_commit: options.tested.base, executable_sha256: protection.executable_sha256,
            config_sha256: protection.config_sha256, expected_scope: protection.scope,
            ...(protection.expected_edge_digest !== undefined ? { expected_edge_digest: protection.expected_edge_digest } : {}) },
        });
        report = supervised.report ?? undefined;
        stdout = supervised.report ?? undefined;
        runnerReceipt = supervised.runner_receipt;
        exit = runnerReceipt ? 0 : 1;
        outcome = runnerReceipt ? "success" : "inconclusive";
        if (!runnerReceipt) healthMetadata = { complete: null, missing_metadata: ["runner_receipt"] };
      }
    } else if (execute) {
      const commands = [...(check.setup ?? []), check.run];
      const deadline = start + (check.timeout_minutes ?? 30) * 60_000;
      for (const [index, command] of commands.entries()) {
        const remaining = Math.floor(deadline - clock());
        if (remaining <= 0) { outcome = "timeout"; exit = null; break; }
        const result = await (deps.execute ?? executeCommand)(command, { cwd: options.cwd, timeoutMs: remaining, ci: options.ci ?? false });
        exit = result.exitCode;
        outcome = result.timedOut ? "timeout" : exit === 0 ? "success" : "failure";
        if (index === commands.length - 1) stdout = result.stdout;
        if (subjectBefore) {
          subjectAfter = await sealedSubject(options.cwd);
          if (sealedDirty || subjectAfter.digest !== subjectBefore.digest || subjectAfter.dirty) {
            sealedDirty = true;
            outcome = "inconclusive";
            exit = 1;
            break;
          }
        }
        if (outcome !== "success") break;
      }
    }
    if (!sealedDirty && kind !== "none") {
      if (execute && check.report_from === "stdout" && stdout) {
        if (kind === "mutation" && stdout.length > bundleLimit) {
          oversizedMutation = true;
          mutationDiagnostic = "TN-REPORT-MALFORMED";
        } else {
          await mkdir(path.dirname(reportPath), { recursive: true });
          await writeFile(await confine(path.relative(options.cwd, reportPath), options.cwd), stdout);
        }
      }
      if (report === undefined && !oversizedMutation) {
        try {
          const confined = await confine(path.relative(options.cwd, reportPath), options.cwd);
          const details = await lstat(confined);
          if (kind === "mutation" && details.size > bundleLimit) {
            oversizedMutation = true;
            mutationDiagnostic = "TN-REPORT-MALFORMED";
          } else {
            if (!details.isFile() || details.size > bundleLimit) throw new Error("invalid report file");
            report = await readFile(confined);
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      if (!report && !oversizedMutation && outcome !== "timeout" && !protection) {
        if (kind === "mutation") mutationDiagnostic = "TN-REPORT-MISSING";
        else outcome = "report-missing";
      }
      if (report && outcome !== "timeout") {
        try {
          if (kind === "mutation") {
            const admitted = mutationReport(report, name);
            if ("diagnostic" in admitted) mutationDiagnostic = admitted.diagnostic;
          } else if (isHealthFormat(kind)) {
            const admitted = readHealthReport(kind, report);
            healthMetadata = {
              ...(check.tool ? { config_digest: check.tool.config_digest } : {}),
              ...("coverage" in admitted ? { complete: admitted.coverage.complete } :
                { complete: null, missing_metadata: [...admitted.missingMetadata] }),
            };
          }
          else {
            const parsed = await parseBundledReport(kind, report, policy.specs.id_prefix);
            if (parsed.teardown_failed || parsed.cases.some((item) => item.status === "error" || item.status === "fail")) outcome = "failure";
          }
        } catch {
          if (kind === "mutation") mutationDiagnostic = "TN-REPORT-MALFORMED";
          else outcome = "report-malformed";
        }
      }
      if (protection && !runnerReceipt) healthMetadata = { ...healthMetadata, complete: null, missing_metadata: ["runner_receipt"] };
    }
    const entryPath = report === undefined ? "none" : safeEntry(`reports/${name}.${ext}`);
    if (report !== undefined) files.set(entryPath, report);
    entries.push({
      name, exit_code: exit, outcome, duration_ms: execute ? Math.max(0, Math.round(clock() - start)) : null,
      report: entryPath, report_sha256: sha256(report ?? Buffer.alloc(0)), inputs: check.inputs ?? [],
      ...healthMetadata,
      ...(runnerReceipt ? { runner_receipt: runnerReceipt } : {}),
      "x-report-kind": kind,
      ...(mutationDiagnostic ? { "x-mutation-diagnostic": mutationDiagnostic } : {}),
      ...(check.dimension ? { "x-dimension": check.dimension } : {}),
      ...(check.method ? { "x-method": check.method } : {}),
      ...(proposed ? { "x-proposed": true } : {}),
      ...(proposedCommand ? { "x-proposed-command": true } : {}),
      ...(subjectBefore && subjectAfter ? {
        "x-subject-before": subjectBefore.digest,
        "x-subject-after": subjectAfter.digest,
      } : {}),
      ...(sealedDirty ? { "x-sealed-dirty": true, "x-sealed-error": "TN-SEALED-DIRTY" } : {}),
    });
  }
  return writeBundle(directory, {
    schema_version: 1, run: options.run, ...(options.pr === undefined ? {} : { pr: options.pr }),
    tested: options.tested, checks: entries, "x-repository": options.repository,
    ...(options.candidate_id ? { "x-candidate-id": options.candidate_id } : {}),
    ...(options.candidate_ref ? { "x-candidate-ref": options.candidate_ref } : {}),
    ...(options.member_work ? { "x-member-work": [...options.member_work] } : {}),
    ...(process.env.ImageOS ? {
      "x-runner-image": `${process.env.ImageOS}${process.env.ImageVersion ? `:${process.env.ImageVersion}` : ""}`,
    } : {}),
  }, files);
}

export function runChecks(policy: Policy, options: Production, deps: VerifyDeps): Promise<BundleData> {
  return produce(policy, options, deps, true);
}

export function bundleExisting(policy: Policy, options: Production, deps: VerifyDeps): Promise<BundleData> {
  return produce(policy, options, deps, false);
}
export type { Production as RunChecksOptions };
