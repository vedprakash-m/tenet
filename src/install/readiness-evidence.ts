/**
 * Signed readiness observations (CP-0034), read from the local evidence ref. Reading only: nothing is fetched,
 * run or written, and an unsigned or unreadable record proves nothing.
 */
import { catFileBatch, git, readBlobsById, readRawTree } from "../core/git.js";
import { jcs, sha256 } from "../core/hash.js";
import { validate } from "../core/schema.js";
import { verifyReceipt, type ReceiptKey, type SignedReceipt } from "../core/sign.js";
import type { Policy } from "../policy/types.js";

const evidenceRef = "refs/tenet/evidence";
const windowMs = 7 * 24 * 60 * 60 * 1000;
const samplesNeeded = 5;
const reproductionsNeeded = 2;
const local = { GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" };

export type Fact = "met" | "missing" | "unknown";
export type Observation = {
  repository: string;
  area: string;
  target_commit: string;
  policy_digest: string;
  environment_digest: string;
  checks_digest: string;
  run_id: string;
  completed_at: string;
  reproduced: boolean;
  checks: { name: string; duration_ms: number | null; outcome: string }[];
};
export type Limits = Record<string, { max_duration_ms: number }>;
export type Target = { commit: string; policy_digest: string };
export type Sample = { from: string; to: string; runs: number; reproductions: number };
export type AreaEvidence = Sample & { environment: Fact; speed: Fact; missing: string[] };

/** The default branch as this clone last saw it, and the digest of its policy file. */
export async function protectedTarget(cwd: string): Promise<Target | undefined> {
  for (const ref of ["refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master"]) {
    const commit = await git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`], { cwd, env: local })
      .then((value) => value.trim(), () => "");
    if (!commit) continue;
    const bytes = (await catFileBatch(commit, ["tenet.yaml"], { cwd, env: local, allowMissing: true })).get("tenet.yaml");
    return bytes ? { commit, policy_digest: "sha256:" + sha256(bytes) } : undefined;
  }
  return undefined;
}

export function checksDigest(checks: Policy["checks"], limits: Limits): string {
  return "sha256:" + sha256(jcs(Object.fromEntries(Object.keys(limits).map((name) => [name, checks?.[name] ?? null]))));
}

/** Every observation on the evidence ref whose signature this key verifies. */
export async function signedObservations(cwd: string, key: ReceiptKey): Promise<Observation[]> {
  const tip = await git(["rev-parse", "--verify", "--quiet", `${evidenceRef}^{commit}`], { cwd, env: local })
    .then((value) => value.trim(), () => "");
  if (!tip) return [];
  const entries = (await readRawTree(tip, { cwd, env: local })).filter((entry) => entry.type === "blob");
  const blobs = await readBlobsById(entries.map((entry) => entry.oid), { cwd, env: local });
  const found: Observation[] = [];
  for (const entry of entries) {
    let signed: SignedReceipt;
    try { signed = JSON.parse(blobs.get(entry.oid)!.toString("utf8")) as SignedReceipt; }
    catch { continue; }
    const receipt = signed?.receipt;
    const payload = receipt?.payload as Observation | undefined;
    if (!payload || receipt.kind !== "observation" || !("run_id" in payload) ||
        signed.envelope?.store_path !== `${evidenceRef}/${entry.path.toString("utf8")}` ||
        !verifyReceipt({ ...signed, key }).valid || !validate("evidence", receipt).ok) continue;
    found.push(payload);
  }
  return found;
}

async function inHistory(cwd: string, commit: string, target: string): Promise<boolean> {
  return git(["merge-base", "--is-ancestor", commit, target], { cwd, env: local }).then(() => true, () => false);
}

const utc = (time: number) => new Date(time).toISOString().replace(/\.\d{3}Z$/, "Z");

export async function areaEvidence(input: {
  cwd: string;
  area: string;
  repository: string;
  target: Target;
  checks: Policy["checks"];
  limits: Limits;
  observations: readonly Observation[];
  asOf: Date;
}): Promise<AreaEvidence> {
  const to = input.asOf.getTime();
  const from = to - windowMs;
  const digest = checksDigest(input.checks, input.limits);
  const history = new Map<string, boolean>();
  const accepted: Observation[] = [];
  for (const item of input.observations) {
    const at = Date.parse(item.completed_at);
    if (item.area !== input.area || item.repository.toLowerCase() !== input.repository ||
        item.policy_digest !== input.target.policy_digest || item.checks_digest !== digest ||
        !(at > from && at <= to)) continue;
    let known = history.get(item.target_commit);
    if (known === undefined) {
      known = await inHistory(input.cwd, item.target_commit, input.target.commit);
      history.set(item.target_commit, known);
    }
    if (known) accepted.push(item);
  }
  // The newest run says which environment is current. Runs of another environment are not comparable.
  accepted.sort((a, b) => Date.parse(b.completed_at) - Date.parse(a.completed_at) || a.run_id.localeCompare(b.run_id));
  const comparable = accepted.filter((item) => item.environment_digest === accepted[0]?.environment_digest);
  // One run is one sample. Two different records under one run ID cannot both be true, so neither is used as proof.
  const runs = new Map<string, Observation[]>();
  for (const item of comparable) {
    const versions = runs.get(item.run_id) ?? [];
    if (!versions.some((version) => jcs(version) === jcs(item))) versions.push(item);
    runs.set(item.run_id, versions);
  }
  const reproductions = [...runs.values()]
    .filter((versions) => versions.length === 1 && versions[0]!.reproduced &&
      versions[0]!.checks.every((check) => check.outcome === "success")).length;

  const missing: string[] = [];
  const environment: Fact = reproductions >= reproductionsNeeded ? "met" : "unknown";
  if (environment !== "met") {
    missing.push(`environment: ${reproductions} of ${reproductionsNeeded} reproductions from separate runs`);
  }

  const latest = [...runs.values()].slice(0, samplesNeeded);
  let failed = 0;
  let slow = 0;
  let unverified = 0;
  for (const versions of latest) {
    if (versions.length > 1) unverified += 1;
    for (const [name, limit] of Object.entries(input.limits)) {
      const results = versions.flatMap((version) => version.checks.filter((check) => check.name === name));
      if (results.some((check) => check.outcome !== "success")) failed += 1;
      else if (results.some((check) => check.duration_ms !== null && check.duration_ms > limit.max_duration_ms)) slow += 1;
      else if (!results.length || results.some((check) => check.duration_ms === null)) unverified += 1;
    }
  }
  let speed: Fact = "met";
  if (failed || slow) speed = "missing";
  else if (unverified || latest.length < samplesNeeded) speed = "unknown";
  if (failed) missing.push(`checks: ${failed} failed or timed-out results in the latest runs`);
  if (slow) missing.push(`checks: ${slow} results over the duration limit`);
  if (unverified) missing.push(`checks: ${unverified} results without a verified outcome and duration`);
  if (latest.length < samplesNeeded) missing.push(`checks: ${latest.length} of ${samplesNeeded} comparable runs`);

  return { from: utc(from), to: utc(to), runs: latest.length, reproductions, environment, speed, missing };
}
