/**
 * The signed list of completed test runs on the default branch (CP-0034, L-0066), read from the local evidence
 * ref. Reading only: nothing is fetched, run or written, and a list that cannot be read proves nothing.
 *
 * Where the recorder puts it: `refs/tenet/evidence/<subject digest>/test-runs-<YYYYMMDD>T<hhmmss>Z.json`, a signed
 * receipt whose `payload` is a `TestRuns` and whose name carries `window.to`.
 */
import { authoritativeBranch, catFileBatch, git, readRawTree, readBlobsById } from "../core/git.js";
import { jcs, sha256 } from "../core/hash.js";
import { readinessCommitDigest, readinessHealthIdPrefix, readinessHealthMaxAge, readinessHealthReceipt,
  type ObservedAreaHealth, type ReadinessHealth } from "../core/readiness-health.js";
import picomatch from "picomatch";
import { parse } from "yaml";
import { protectedMatchers } from "../policy/protected.js";
import { validate } from "../core/schema.js";
import type { TestRun, TestRuns } from "../core/readiness-runs.js";
import { verifyReceipt, type ReceiptKey, type SignedReceipt } from "../core/sign.js";
import { configuredWorkflowFile, matchesWorkflow } from "../core/workflow.js";

const evidenceRef = "refs/tenet/evidence";
const windowMs = 7 * 24 * 60 * 60 * 1000;
const runsNeeded = 5;
const successesNeeded = 2;
const local = { GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" };

export type Fact = "met" | "missing" | "unknown";

export type RunList = { list: TestRuns } | { unreadable: string };
export type Target = { commit: string };
export type RunEvidence = {
  from: string; to: string; runs: number; successful_runs: number; listed_to: string | null; state: Fact; missing: string[];
};

/** The default branch as this clone last saw it, when it holds a policy. Never guessed. */
export async function protectedTarget(cwd: string, named?: string): Promise<Target | undefined> {
  const commit = await authoritativeBranch(cwd, named);
  if (!commit) return undefined;
  const bytes = (await catFileBatch(commit, ["tenet.yaml"], { cwd, env: local, allowMissing: true })).get("tenet.yaml");
  return bytes ? { commit } : undefined;
}

const stampOf = (time: string) => time.replace(/[-:]/g, "");

/** The newest list on the evidence ref that was made by `asOf` for the commit `tip`. An older one never stands in. */
export async function signedRunList(
  cwd: string, key: ReceiptKey, repository: string, asOf: Date, tip: string,
): Promise<RunList> {
  const evidenceTip = await git(["rev-parse", "--verify", "--quiet", `${evidenceRef}^{commit}`], { cwd, env: local })
    .then((value) => value.trim(), () => "");
  const none = { unreadable: "no list of test runs is on the local evidence ref" };
  if (!evidenceTip) return none;
  const latest = stampOf(asOf.toISOString().replace(/\.\d{3}Z$/, "Z"));
  const listed = (await readRawTree(evidenceTip, { cwd, env: local })).flatMap((entry) => {
    const file = entry.path.toString("utf8");
    const stamp = /(?:^|\/)test-runs-(\d{8}T\d{6}Z)\.json$/.exec(file)?.[1];
    return entry.type === "blob" && stamp && stamp <= latest ? [{ file, stamp, oid: entry.oid }] : [];
  });
  // Runs after an older list was made are unseen, so only this very commit's lists speak for it.
  const directory = `${readinessCommitDigest(tip)}/`;
  const named = listed.filter(({ file }) => file.startsWith(directory));
  const newest = named.map(({ stamp }) => stamp).sort().at(-1);
  if (!newest) return listed.length ? { unreadable: "no list for the current commit yet" } : none;
  const chosen = named.filter(({ stamp }) => stamp === newest);
  const blobs = await readBlobsById(chosen.map(({ oid }) => oid), { cwd, env: local });
  const lists: TestRuns[] = [];
  for (const { file, oid } of chosen) {
    let signed: SignedReceipt;
    try { signed = JSON.parse(blobs.get(oid)!.toString("utf8")) as SignedReceipt; }
    catch { return { unreadable: "the newest list of test runs is not readable" }; }
    const receipt = signed?.receipt;
    const payload = receipt?.payload as TestRuns | undefined;
    if (!payload || signed.envelope?.store_path !== `${evidenceRef}/${file}` || !verifyReceipt({ ...signed, key }).valid) {
      return { unreadable: "the newest list of test runs does not verify with this key" };
    }
    if (receipt.kind !== "observation" || !validate("evidence", receipt).ok || !Array.isArray(payload.runs) ||
        stampOf(payload.window.to) !== newest) {
      return { unreadable: "the newest list of test runs is not in the expected form" };
    }
    const subject = receipt.subject as { kind?: unknown; digest?: unknown };
    if (subject.kind !== "commit" || subject.digest !== readinessCommitDigest(tip)) {
      return { unreadable: "no list for the current commit yet" };
    }
    if (payload.repository.toLowerCase() !== repository) {
      return { unreadable: "the newest list of test runs is for another repository" };
    }
    lists.push(payload);
  }
  return lists.every((list) => jcs(list) === jcs(lists[0])) ? { list: lists[0]! }
    : { unreadable: "two different lists of test runs have the same time" };
}

/** Read the newest health result for this exact protected commit using local objects only. */
export async function signedAreaHealth(cwd: string, key: ReceiptKey, repository: string, target: Target,
  asOf: Date): Promise<Readonly<Record<string, ObservedAreaHealth>>> {
  try {
    const tip = (await git(["rev-parse", "--verify", "--quiet", `${evidenceRef}^{commit}`], { cwd, env: local })).trim();
    const prefix = `${readinessCommitDigest(target.commit)}/${readinessHealthIdPrefix}`;
    const latest = asOf.toISOString().replace(/[-:.]/g, "");
    const files = (await readRawTree(tip, { cwd, env: local })).flatMap(({ path, type, oid }) => {
      const name = path.toString("utf8");
      if (type !== "blob" || !name.startsWith(prefix)) return [];
      const times = /^(\d{8}T\d{9}Z)-\d{20}-\d{3}-(\d{8}T\d{9}Z)\.json$/.exec(name.slice(prefix.length));
      return times && times[2]! <= latest ? [{ name, oid }] : [];
    });
    const file = files.sort((a, b) => Buffer.compare(Buffer.from(b.name), Buffer.from(a.name)))[0];
    if (!file) return {};
    const bytes = (await readBlobsById([file.oid], { cwd, env: local })).get(file.oid);
    if (!bytes) return {};
    const signed = JSON.parse(bytes.toString("utf8")) as SignedReceipt;
    if (signed.envelope?.store_path !== `${evidenceRef}/${file.name}` || !verifyReceipt({ ...signed, key }).valid) return {};
    const payload = signed.receipt["x-readiness-health"] as ReadinessHealth | undefined;
    if (!payload || payload.repository !== repository.toLowerCase() ||
        !payload.areas || typeof payload.areas !== "object" || Array.isArray(payload.areas) ||
        Object.values(payload.areas).some((state) => state !== "ready" && state !== "unknown" && state !== "declined")) return {};
    const policy = (await catFileBatch(target.commit, ["tenet.yaml"], { cwd, env: local, allowMissing: true })).get("tenet.yaml");
    const start = Date.parse(payload.started_at);
    const observed = Date.parse(payload.observed_at);
    if (!policy || payload.policy_digest !== `sha256:${sha256(policy)}` ||
        !(observed >= start && observed <= asOf.getTime() && start >= asOf.getTime() - readinessHealthMaxAge) ||
        jcs(signed.receipt) !== jcs(readinessHealthReceipt(target.commit, payload))) return {};
    return payload.areas;
  } catch {
    return {};
  }
}

/**
 * The file of the test workflow on the default branch, given by display name, file name or path as the recorder
 * reads it. Undefined when no file, or more than one, answers to it.
 */
async function workflowPath(cwd: string, tip: string, configured: string): Promise<string | undefined> {
  const options = { cwd, env: local };
  const files = (await git(["ls-tree", "--name-only", "-z", tip, "--", ".github/workflows/"], options))
    .split("\0").filter((file) => /\.ya?ml$/.test(file));
  if (configuredWorkflowFile(configured) !== undefined) {
    return files.find((path) => matchesWorkflow({ workflow: "", path }, configured));
  }
  const found: string[] = [];
  for (const [path, bytes] of await catFileBatch(tip, files, options)) {
    let name: unknown;
    try { name = (parse(bytes.toString("utf8")) as { name?: unknown } | null)?.name; }
    catch { return undefined; }
    // The forge calls a workflow without a name by its path.
    if (matchesWorkflow({ workflow: typeof name === "string" ? name : path, path }, configured)) found.push(path);
  }
  return found.length === 1 ? found[0] : undefined;
}

/**
 * Whether the files that must be protected are on the default branch: the policy, the lock, the test workflow and
 * something for each `protect` entry. A rule that is enforced over files that are not there proves nothing.
 */
export async function protectedCoverage(
  cwd: string, tip: string, policy: { protect?: string[]; ci?: { test_workflow?: string } }, enforced: boolean,
): Promise<{ state: Fact; missing: string[] }> {
  if (!enforced) return { state: "missing", missing: ["protected paths: the protected-surfaces rule is not enforced"] };
  const configured = policy.ci?.test_workflow ?? "Tenet tests";
  let files: string[];
  let workflow: string | undefined;
  try {
    files = (await git(["ls-tree", "-r", "--name-only", "-z", tip], { cwd, env: local })).split("\0").filter(Boolean);
    workflow = configuredWorkflowFile(configured) ?? await workflowPath(cwd, tip, configured);
  } catch {
    return { state: "unknown", missing: ["protected paths: the default branch's files cannot be read"] };
  }
  const matchers = protectedMatchers(
    [".github/workflows/tenet-tests.yml", ".github/workflows/tenet.yml", ...(workflow ? [workflow] : [])], policy.protect);
  const missing = ["tenet.yaml", "tenet.lock", ...(workflow ? [workflow] : [])]
    .filter((file) => !files.includes(file) || !matchers.some((matches) => matches(file)))
    .map((file) => `protected paths: ${file} is not on the default branch`);
  for (const glob of policy.protect ?? []) {
    const matches = picomatch(glob, { dot: true });
    if (!files.some((file) => matches(file))) missing.push(`protected paths: ${glob} matches no file`);
  }
  if (missing.length) return { state: "missing", missing };
  return workflow ? { state: "met", missing }
    : { state: "unknown", missing: [`protected paths: the test workflow ${configured} was not found`] };
}

/** Whether a run's commit is on the default branch and ran under the same policy and test workflow. */
async function comparable(cwd: string, commit: string, target: string, files: string[]): Promise<boolean> {
  const options = { cwd, env: local };
  if (!await git(["merge-base", "--is-ancestor", commit, target], options).then(() => true, () => false)) return false;
  for (const file of files) {
    const [then, now] = await Promise.all([commit, target].map((revision) =>
      git(["rev-parse", "--verify", "--quiet", `${revision}:${file}`], options).then((value) => value.trim(), () => "")));
    // A file that is missing is unknown, never equal to another missing one.
    if (!then || then !== now) return false;
  }
  return true;
}

const utc = (time: number) => new Date(time).toISOString().replace(/\.\d{3}Z$/, "Z");

export async function runEvidence(input: {
  cwd: string;
  target: Target;
  workflow: string;
  maxRunMinutes: number;
  found: RunList;
  asOf: Date;
}): Promise<RunEvidence> {
  const to = input.asOf.getTime();
  const from = to - windowMs;
  const base = { from: utc(from), to: utc(to), runs: 0, successful_runs: 0 };
  const unknown = (reason: string, listed: string | null = null): RunEvidence =>
    ({ ...base, listed_to: listed, state: "unknown", missing: [reason] });
  if ("unreadable" in input.found) return unknown(`test runs: ${input.found.unreadable}`);
  const list = input.found.list;
  const listed = list.window.to;
  if (!list.complete) return unknown("test runs: the list has a gap", listed);

  const attempts = new Map<string, TestRun>();
  for (const run of list.runs) {
    const name = jcs([run.run_id, run.attempt]);
    const earlier = attempts.get(name);
    if (earlier && jcs(earlier) !== jcs(run)) return unknown(`test runs: run ${run.run_id} is listed twice differently`, listed);
    if (!(Date.parse(run.completed_at) >= Date.parse(list.window.from) && Date.parse(run.completed_at) <= Date.parse(listed))) {
      return unknown(`test runs: run ${run.run_id} is outside the listed time`, listed);
    }
    attempts.set(name, run);
  }
  const latest = [...attempts.values()]
    .filter((run) => Date.parse(run.completed_at) > from && Date.parse(run.completed_at) <= to)
    .sort((a, b) => Date.parse(b.completed_at) - Date.parse(a.completed_at) ||
      a.run_id.localeCompare(b.run_id) || b.attempt - a.attempt)
    .slice(0, runsNeeded);

  const workflow = await workflowPath(input.cwd, input.target.commit, input.workflow);
  if (!workflow) return unknown(`test runs: the test workflow ${input.workflow} was not found on the default branch`, listed);
  const files = ["tenet.yaml", workflow];
  let failed = 0;
  let slow = 0;
  let other = 0;
  const successes = new Set<string>();
  for (const run of latest) {
    const minutes = (Date.parse(run.completed_at) - Date.parse(run.started_at)) / 60_000;
    if (!await comparable(input.cwd, run.commit, input.target.commit, files)) other += 1;
    else if (run.result !== "success") failed += 1;
    else if (!(minutes >= 0)) other += 1;
    else if (minutes > input.maxRunMinutes) slow += 1;
    else successes.add(run.run_id);
  }
  const missing: string[] = [];
  if (failed) missing.push(`test runs: ${failed} of the latest runs did not succeed`);
  if (slow) missing.push(`test runs: ${slow} of the latest runs took longer than ${input.maxRunMinutes} minutes`);
  if (other) missing.push(`test runs: ${other} of the latest runs are not comparable with the default branch`);
  if (latest.length < runsNeeded) missing.push(`test runs: ${latest.length} of ${runsNeeded} completed runs in seven days`);
  if (successes.size < successesNeeded) missing.push(`test runs: ${successes.size} of ${successesNeeded} successful runs`);
  const state: Fact = failed || slow ? "missing" : missing.length ? "unknown" : "met";
  return { ...base, runs: latest.length, successful_runs: successes.size, listed_to: listed, state, missing };
}
