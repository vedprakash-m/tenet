import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { confine } from "../core/fs.js";
import { git } from "../core/git.js";
import type { Policy } from "../policy/index.js";
import { declaredTags, itemResults } from "../reports/index.js";
import type { TestReport } from "../reports/index.js";
import { parseBundledReport, type TestReportKind } from "../verify/bundle.js";
import { executeCommand } from "../verify/run-checks.js";

export type BaselineRun = { failed: true; failure_id: string } | { failed: false; reason: string };

const testReports: Partial<Record<string, "xml" | "json">> =
  { junit: "xml", ctrf: "json", "go-test-json": "json", "jest-json": "json" };

/**
 * Runs the policy's test checks on a temporary clone of `commit` with only the pinned test files added, and
 * says whether every mapped case was reported failed there. Setup commands are not run, so nothing is
 * installed. The user's checkout, index and branches are not touched, and the clone is always removed.
 */
export async function runBaseline(input: {
  cwd: string; commit: string; policy: Policy; tests: readonly string[]; cases: readonly string[];
}): Promise<BaselineRun> {
  const checks = Object.entries(input.policy.checks ?? {}).filter(([, check]) => testReports[check.report]);
  if (!input.cases.length) return { failed: false, reason: "no acceptance case is proven by a test" };
  if (!checks.length) return { failed: false, reason: "the policy has no check with a test report" };
  const temporary = await mkdtemp(path.join(tmpdir(), "tenet-baseline-"));
  try {
    const checkout = path.join(temporary, "checkout");
    // A clone of its own: nothing is written into the user's repository, not even a worktree entry.
    const quiet = ["-c", `core.hooksPath=${path.join(temporary, "no-hooks")}`, "-c", "filter.lfs.smudge=",
      "-c", "filter.lfs.process=", "-c", "filter.lfs.required=false",
      "-c", "core.autocrlf=false", "-c", "core.safecrlf=false"];
    await git([...quiet, "clone", "--quiet", "--shared", "--no-checkout", path.resolve(input.cwd), checkout],
      { cwd: temporary });
    await git([...quiet, "checkout", "--quiet", "--detach", input.commit], { cwd: checkout });
    for (const name of input.tests) {
      const target = await confine(name, checkout);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, await readFile(await confine(name, input.cwd)));
    }
    // Committed in the clone only, so that tags are attributed the way the recorder attributes them.
    await git([...quiet, "add", "--force", "--", ...input.tests], { cwd: checkout });
    await git([...quiet, "-c", "user.name=Tenet", "-c", "user.email=tenet@localhost", "-c", "commit.gpgsign=false",
      "commit", "--quiet", "--no-verify", "--allow-empty", "-m", "pinned tests"], { cwd: checkout });
    const reports: TestReport[] = [];
    for (const [name, check] of checks) {
      const reportPath = await confine(check.report_path ?? `.tenet/reports/${name}.${testReports[check.report]}`, checkout);
      await mkdir(path.dirname(reportPath), { recursive: true });
      await rm(reportPath, { force: true });
      const result = await executeCommand(check.run,
        { cwd: checkout, timeoutMs: (check.timeout_minutes ?? 30) * 60_000, ci: false });
      if (result.timedOut) return { failed: false, reason: `check ${name} timed out` };
      if (check.report_from === "stdout") await writeFile(reportPath, result.stdout);
      try {
        const report = await parseBundledReport(check.report as TestReportKind, await readFile(reportPath),
          input.policy.specs.id_prefix);
        if (report.inconclusive || report.teardown_failed) {
          return { failed: false, reason: `check ${name} did not finish its run` };
        }
        reports.push(report);
      } catch {
        return { failed: false, reason: `check ${name} left no readable report; its dependencies may be missing` };
      }
    }
    const declared = await declaredTags(input.commit, "HEAD", input.policy.specs.id_prefix, { cwd: checkout });
    return unprovenCase(input.cases, reports, declared) ?? { failed: true, failure_id: input.cases.join(",") };
  } finally {
    await rm(temporary, { recursive: true, force: true, maxRetries: 5 });
  }
}

/**
 * The first case not reported failed, and how to fix its test. A file that cannot load reports no case, so it
 * proves nothing: this is the one place to change if a missing symbol is to count (PRD R-172).
 */
function unprovenCase(
  cases: readonly string[], reports: TestReport[], declared: Awaited<ReturnType<typeof declaredTags>>,
): BaselineRun | null {
  const status = new Map(reports.flatMap((report) => report.cases.map((entry) => [entry.full_name, entry.status])));
  for (const item of itemResults(cases.map((id) => ({ id })), reports, declared)) {
    const allFailed = item.result === "failed" && item.coverage === "confirmed" &&
      item.names.every((name) => status.get(name) === "fail");
    if (allFailed) continue;
    const found = item.result === "passed" ? "passed" : item.result === "skipped" ? "was skipped" :
      item.result === "no-test" ? "has no tagged test" : "was not reported failed";
    return { failed: false, reason: `${item.id} ${found} on the code without the change. Each case needs a tagged ` +
      "test that runs and fails there; load code that does not exist yet inside the test, not at the top of the file" };
  }
  return null;
}
