import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, rmdir, stat, symlink, unlink, writeFile } from "node:fs/promises";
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

/** Manifests of ecosystems whose installed packages this cannot yet judge. */
const otherManifests = /^(requirements.*\.txt|pyproject\.toml|setup\.py|Pipfile|go\.mod|Cargo\.toml|Gemfile|composer\.json|pom\.xml|build\.gradle(\.kts)?|.*\.(csproj|sln))$/;

function inside(directory: string, target: string): boolean {
  const relative = path.relative(directory, target);
  return !relative.startsWith("..") && !path.isAbsolute(relative);
}

const lockfiles = /^(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|pnpm-workspace\.yaml|bun\.lockb?)$/;
const dependencyFields = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "workspaces",
  "overrides", "resolutions", "pnpm", "imports", "bundledDependencies", "bundleDependencies"];

/** What a manifest or lockfile says about dependencies, or null when the file is absent. */
async function dependencyText(filename: string): Promise<string | null> {
  const text = await readFile(filename, "latin1").catch(() => null);
  if (text === null || path.basename(filename) !== "package.json") return text?.replaceAll("\r\n", "\n") ?? null;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const said = dependencyFields.map((key) => parsed[key] ?? null);
    return said.some((value) => value !== null) ? JSON.stringify(said) : null;
  } catch { return text; }
}

/**
 * The first manifest or lockfile whose dependencies differ between the checkout and the baseline. The installed
 * packages follow the checkout, so with one changed a failure could come from the change's packages.
 */
async function changedDependencies(cwd: string, checkout: string): Promise<string | null> {
  const listed = (await git(["ls-files", "-z"], { cwd: checkout })) +
    (await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd }));
  const names = new Set(listed.split("\0").filter((name) =>
    path.posix.basename(name) === "package.json" || lockfiles.test(path.posix.basename(name))));
  for (const name of [...names].sort()) {
    if (await dependencyText(path.join(cwd, name)) !== await dependencyText(path.join(checkout, name))) return name;
  }
  return null;
}

/** A path still to look at: the package it belongs to, and whether it holds packages. */
type Look = { at: string; name: string; modules: boolean; scope?: string };

/**
 * The first installed package that can reach the user's `root` other than through `dependencies`, following
 * every link, also out of the checkout and back. A path that cannot be resolved or read counts as reaching it.
 */
async function leadsBack(dependencies: string, root: string): Promise<string | null> {
  const queue: Look[] = [{ at: dependencies, name: "node_modules", modules: true }];
  const seen = new Set<string>();
  for (let index = 0; index < queue.length; index += 1) {
    const { at, name, modules, scope } = queue[index]!;
    try {
      const real = await realpath(at);
      if (inside(real, root) || inside(root, real) && !inside(dependencies, real)) return name;
      if (seen.has(real) || !(await stat(real)).isDirectory()) continue;
      seen.add(real);
      // A package outside the project also finds packages in the folders above it.
      if (!inside(dependencies, real)) {
        for (let above = path.dirname(real); above !== path.dirname(above); above = path.dirname(above)) {
          const beside = path.join(above, "node_modules");
          if (await lstat(beside).catch(() => null)) queue.push({ at: beside, name: "node_modules", modules: true });
        }
      }
      // Packages first, so that the one named is a package and not an entry of `.bin`.
      const entries = (await readdir(real, { withFileTypes: true }))
        .sort((left, right) => Number(left.name.startsWith(".")) - Number(right.name.startsWith(".")));
      for (const entry of entries) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const child = path.join(real, entry.name);
        if (modules && !scope && entry.name.startsWith("@")) {
          queue.push({ at: child, name: entry.name, modules: true, scope: entry.name });
        } else {
          queue.push({ at: child, name: modules ? (scope ? `${scope}/` : "") + entry.name : name,
            modules: entry.name === "node_modules" });
        }
      }
    } catch {
      return name;
    }
  }
  return null;
}

/** The repository's main checkout, or `cwd` itself when it has none. */
async function mainCheckout(cwd: string): Promise<string> {
  const [first, ...attributes] = (await git(["worktree", "list", "--porcelain", "-z"], { cwd })).split("\0\0")[0]!.split("\0");
  return first?.startsWith("worktree ") && !attributes.includes("bare") ? path.resolve(first.slice("worktree ".length)) : cwd;
}

/**
 * Lets the clone use the project's installed Node packages, through one link and installing nothing. Returns the
 * link to remove, or why the baseline cannot be trusted with these dependencies. Other ecosystems are not guessed.
 */
async function linkDependencies(worktree: string, checkout: string): Promise<{ link?: string; reason?: string }> {
  const names = await readdir(checkout);
  const other = names.find((name) => otherManifests.test(name) || name === ".pnp.cjs");
  if (other) return { reason: `${other} is present, and only Node's node_modules are supported for a baseline` };
  if (names.includes("node_modules")) return {};
  // A linked worktree, such as the runner's, usually has no packages of its own; the main checkout has them.
  const cwd = await lstat(path.join(worktree, "node_modules")).then(() => worktree, () => mainCheckout(worktree));
  // A main checkout that is, or keeps its packages, inside another worktree would hand the change its own baseline.
  const own = await realpath(worktree);
  if (path.relative(own, await realpath(cwd)) !== "") {
    for (const at of [cwd, path.join(cwd, "node_modules")]) {
      const real = await realpath(at).catch(() => null);
      if (real !== null && inside(own, real)) {
        return { reason: `${at === cwd ? "the main checkout" : "the main checkout's node_modules"} leads back into ` +
          "this worktree, so it could carry the change into the baseline" };
      }
    }
  }
  const changed = await changedDependencies(cwd, checkout);
  if (changed) {
    return { reason: `${changed} asks for other dependencies than the code without the change, ` +
      "so the installed packages are not that code's" };
  }
  const modules = path.join(cwd, "node_modules");
  if (!await lstat(modules).catch(() => null)) {
    const manifest = await readFile(path.join(checkout, "package.json"), "utf8").catch(() => "{}");
    let declared = false;
    try {
      const parsed = JSON.parse(manifest) as Record<string, object | undefined>;
      declared = ["dependencies", "devDependencies", "optionalDependencies"]
        .some((key) => Object.keys(parsed[key] ?? {}).length > 0);
    } catch { return { reason: "package.json is not readable" }; }
    return declared ? { reason: "the project's dependencies are not installed" } : {};
  }
  const root = await realpath(cwd);
  const real = await realpath(modules).catch(() => null);
  if (real === null || inside(root, real) && real !== path.join(root, "node_modules")) {
    return { reason: "dependency folder node_modules cannot be shown to be separate from the checkout" };
  }
  const back = await leadsBack(real, root) ?? (cwd === worktree ? null : await leadsBack(real, await realpath(worktree)));
  if (back) {
    return { reason: `dependency ${back} resolves back into the checkout, so it could carry the change into the baseline` };
  }
  const link = path.join(checkout, "node_modules");
  await symlink(real, link, "junction");
  return { link };
}

/**
 * Runs the policy's test checks on a temporary clone of `commit` with only the pinned test files added, and
 * says whether every mapped case was reported failed there. Setup commands are not run, so nothing is
 * installed. The user's checkout, index and branches are not touched, and the clone is always removed.
 * The installed dependencies are shared, not copied: they are meant to be read, but a check could write there.
 */
export async function runBaseline(input: {
  cwd: string; commit: string; policy: Policy; tests: readonly string[]; cases: readonly string[];
}): Promise<BaselineRun> {
  const checks = Object.entries(input.policy.checks ?? {}).filter(([, check]) => testReports[check.report]);
  if (!input.cases.length) return { failed: false, reason: "no acceptance case is proven by a test" };
  if (!checks.length) return { failed: false, reason: "the policy has no check with a test report" };
  const temporary = await mkdtemp(path.join(tmpdir(), "tenet-baseline-"));
  let link: string | undefined;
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
    const dependencies = await linkDependencies(input.cwd, checkout);
    if (dependencies.reason) return { failed: false, reason: dependencies.reason };
    link = dependencies.link;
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
    // The link goes first and by itself, so that removing the clone can never reach what it points at.
    const unlinked = link === undefined ||
      await unlink(link).catch(() => rmdir(link!)).then(() => true, () => false);
    if (unlinked) await rm(temporary, { recursive: true, force: true, maxRetries: 5 });
  }
}

/**
 * The first case not reported failed, and how to fix its test. A file that cannot load reports no case, so it
 * proves nothing: this is the one place to change if a missing symbol is to count (PRD R-172).
 */
function unprovenCase(
  cases: readonly string[], reports: TestReport[], declared: Awaited<ReturnType<typeof declaredTags>>,
): BaselineRun | null {
  // A name can be reported more than once, in one report (kept as attempts) or in several. One result that is
  // not a failure is enough to prove nothing.
  const notFailed = new Set(reports.flatMap((report) => report.cases)
    .filter((entry) => [entry.status, ...entry.attempts].some((status) => status !== "fail"))
    .map((entry) => entry.full_name));
  for (const item of itemResults(cases.map((id) => ({ id })), reports, declared)) {
    const allFailed = item.result === "failed" && item.coverage === "confirmed" &&
      !item.names.some((name) => notFailed.has(name));
    if (allFailed) continue;
    const found = item.result === "passed" ? "passed" : item.result === "skipped" ? "was skipped" :
      item.result === "no-test" ? "has no tagged test" : "was not reported failed";
    return { failed: false, reason: `${item.id} ${found} on the code without the change. Each case needs a tagged ` +
      "test that runs and fails there; load code that does not exist yet inside the test, not at the top of the file" };
  }
  return null;
}
