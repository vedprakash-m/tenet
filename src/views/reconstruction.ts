import { catFileBatch, git } from "../core/git.js";
import { decisionRecordFilter } from "../kernel/review-validity.js";

type JsonRecord = Record<string, unknown>;
type Stored = { path: string; value: JsonRecord };

export type WorkReconstruction = {
  records_revision: string | null;
  work: string;
  authorization: {
    state: "authorized" | "unknown";
    actor: string | null;
    target: string | null;
    tested_revision: string | null;
    request_id: string | null;
    source: string | null;
  };
  checks: {
    state: "passed" | "failed" | "unknown";
    evaluation_id: string | null;
    tested_revision: string | null;
    total: number | null;
    passed: number | null;
    failed: number | null;
    skipped: number | null;
    badge: string | null;
    degraded: string[];
    source: string | null;
  };
  disposition: { may_proceed: boolean | null; reason: string };
  unknowns: Array<{ question: string; resolver: string }>;
  sources: string[];
};

function record(value: unknown): JsonRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as JsonRecord : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function key(value: string): boolean {
  return /^[A-Za-z0-9-]+$/.test(value);
}

function revision(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value) ? value : null;
}

function subjectHead(value: unknown, head: string): boolean {
  const subject = record(value);
  const digest = subject && text(subject.digest);
  if (!digest) return false;
  const algorithm = head.length === 40 ? "sha1" : "sha256";
  return digest === head || digest === `${algorithm}:${head}` || digest === `${algorithm}-${head}`;
}

function sameSubject(left: unknown, right: unknown): boolean {
  const a = record(left);
  const b = record(right);
  return a !== null && b !== null && text(a.kind) !== null && a.kind === b.kind &&
    text(a.digest) !== null && a.digest === b.digest && a.base === b.base;
}

function time(value: unknown): number | null {
  const parsed = text(value);
  if (!parsed) return null;
  const result = Date.parse(parsed);
  return Number.isFinite(result) ? result : null;
}

function later(left: string | null, right: string | null): boolean {
  const a = time(left);
  const b = time(right);
  return a !== null && (b === null || a > b);
}

async function localTip(cwd: string): Promise<string | null> {
  try {
    return (await git(["rev-parse", "--verify", "--quiet", "refs/tenet/records^{commit}"], {
      cwd, env: { GIT_NO_LAZY_FETCH: "1" },
    })).trim() || null;
  } catch (error) {
    if (error instanceof Error && Reflect.get(error, "code") === 1) return null;
    throw error;
  }
}

async function storedFiles(cwd: string, tip: string, work: string): Promise<Map<string, Stored>> {
  const options = { cwd, env: { GIT_NO_LAZY_FETCH: "1" } };
  const listing = await git(["ls-tree", "-r", "--name-only", "-z", tip, "--",
    `proof/${work}/`, "decisions/requests/", "decisions/presentations/", `observations/${work}/`], options);
  const names = listing.split("\0").filter((name) =>
    name === `proof/${work}/latest` || name.endsWith(".json"));
  const contents = await catFileBatch(tip, names, options);
  const files = new Map<string, Stored>();
  for (const [name, bytes] of contents) {
    const raw = bytes.toString("utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`Invalid records JSON at ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const value = record(parsed);
    if (!value) throw new Error(`Invalid records JSON at ${name}: expected an object`);
    files.set(name, { path: name, value });
  }
  return files;
}

function requestFiles(files: ReadonlyMap<string, Stored>): Stored[] {
  return [...files.values()].filter((entry) => entry.path.startsWith("decisions/requests/"));
}

function presentationFiles(files: ReadonlyMap<string, Stored>): Stored[] {
  return [...files.values()].filter((entry) => entry.path.startsWith("decisions/presentations/"));
}

function observations(files: ReadonlyMap<string, Stored>, work: string): Stored[] {
  return [...files.values()].filter((entry) => entry.path.startsWith(`observations/${work}/`) &&
    entry.value.kind === "decision-observation");
}

function matchingDecision(
  files: ReadonlyMap<string, Stored>, work: string, evaluation: string | null, head: string | null,
): { decision: Stored; request: Stored; presentation: Stored } | null {
  if (!evaluation || !head) return null;
  const requests = requestFiles(files);
  const presentations = presentationFiles(files);
  const active = decisionRecordFilter([...files].map(([name, item]) => [name, item.value]));
  const candidates = observations(files, work).flatMap((entry) => {
    const data = record(entry.value.data);
    const decision = data && record(data.decision);
    const observation = data && record(data.observation);
    const actor = decision && text(decision.actor);
    if (!data || !decision || !observation || data.pr !== undefined && String(data.pr) !== work.slice(3) ||
      !active(entry.path, data) ||
      data.repository !== undefined && !text(data.repository) ||
      data.request_id !== undefined && data.request_id !== decision.request_id ||
      observation.stale === true || observation.expired === true || observation.rejected === true ||
      observation.state !== undefined && observation.state !== "approved" ||
      observation.reviewed_commit !== undefined && observation.reviewed_commit !== head ||
      observation.reviewed_revision !== undefined && observation.reviewed_revision !== head ||
      !actor || !text(decision.target) || !text(decision.request_id) ||
      decision.evaluation_id !== evaluation || !subjectHead(decision.subject, head)) return [];
    const request = requests.find((item) =>
      item.value.request_id === decision.request_id && item.value.work === work &&
      item.value.evaluation_id === evaluation && item.value.target === decision.target &&
      (data.repository === undefined || item.value.repository === data.repository) && sameSubject(item.value.subject, decision.subject) &&
      (item.value.decision_kind === undefined || item.value.decision_kind === decision.kind ||
        item.value.decision_kind === "approve" && decision.kind === "choose") &&
      (item.value.allowed_actors === undefined || strings(item.value.allowed_actors).includes(actor)) &&
      (item.value.policy_revision === undefined || record(decision.proof)?.policy_revision === item.value.policy_revision));
    if (!request) return [];
    const created = time(observation.created_at);
    const expires = request.value.expires_at === undefined ? null : time(request.value.expires_at);
    if (created === null || request.value.expires_at !== undefined && (expires === null || created >= expires)) return [];
    const matching = presentations.filter((item) => {
      const value = item.value;
      const presented = time(value.presented_at);
      return value.request_id === decision.request_id && value.repository === request.value.repository &&
        value.work === work && value.evaluation_id === evaluation && value.commit === head &&
        presented !== null && presented <= created;
    });
    matching.sort((a, b) => (time(b.value.presented_at) ?? 0) - (time(a.value.presented_at) ?? 0) || a.path.localeCompare(b.path));
    const presentation = matching[0];
    if (!presentation) return [];
    return [{ decision: { path: entry.path, value: decision }, request, presentation,
      created: text(observation.created_at) }];
  });
  candidates.sort((a, b) => later(a.created, b.created) ? -1 : later(b.created, a.created) ? 1 :
    a.decision.path.localeCompare(b.decision.path));
  return candidates[0] ?? null;
}

/** A run can be kept more than once, when an answer changed its result: the record added last is the newest. */
async function newestProof(cwd: string, tip: string | null, files: Map<string, Stored>, folder: string,
  run: string): Promise<string> {
  const plain = `${folder}${run}.json`;
  const kept = [...files.keys()].filter((name) => name === plain ||
    name.startsWith(`${folder}${run}-decision-`) && name.endsWith(".json"));
  if (!tip || !kept.some((name) => name !== plain)) return plain;
  const added = await git(["log", "--diff-filter=A", "--format=", "--name-only", tip, "--", folder], { cwd });
  return added.split("\n").find((name) => kept.includes(name)) ?? plain;
}

export async function reconstructWork(cwd: string, inputWork: string): Promise<WorkReconstruction> {
  if (!/^pr-[1-9][0-9]*$/.test(inputWork)) {
    throw new Error("work must be a pull-request work ID such as pr-144");
  }
  const work = inputWork;
  const tip = await localTip(cwd);
  const files = tip ? await storedFiles(cwd, tip, work) : new Map<string, Stored>();
  const latestPath = `proof/${work}/latest`;
  const latest = files.get(latestPath)?.value;
  const evaluation = latest ? text(latest.evaluation_id) : null;
  const run = latest ? text(latest.id) : null;
  const attempt = latest ? number(latest.attempt) : null;
  const proofPath = evaluation && key(evaluation) && run && key(run) && attempt !== null && attempt > 0
    ? await newestProof(cwd, tip, files, `proof/${work}/${evaluation}/`, `${run}-${attempt}`) : null;
  const proofEntry = proofPath ? files.get(proofPath) : undefined;
  const proof = proofEntry?.value;
  const proofEvaluation = proof && text(proof.evaluation_id);
  const validProof = proof && proofEvaluation === evaluation ? proof : undefined;
  const tested = validProof ? record(validProof.tested) : null;
  const head = tested ? revision(tested.head) ?? (tested.kind === "head" ? revision(tested.commit) : null) : null;
  const testedCommit = tested ? revision(tested.commit) : null;
  const tests = validProof ? record(validProof.tests) : null;
  const total = tests ? number(tests.total) : null;
  const passed = tests ? number(tests.passed) : null;
  const failed = tests ? number(tests.failed) : null;
  const skipped = tests ? number(tests.skipped) : null;
  const degraded = validProof ? strings(validProof.degraded) : [];
  const blocking = validProof && Array.isArray(validProof.rules) &&
    validProof.rules.some((rule) => record(rule)?.would_block === true);
  const checkState = !validProof || !head || !testedCommit || !tests ||
    tests.report === "missing" || tests.report === "malformed" ? "unknown"
    : failed !== null && failed > 0 || blocking || degraded.length > 0 || validProof.conclusion === "failure" ? "failed"
      : failed === 0 ? "passed" : "unknown";
  const binding = matchingDecision(files, work, evaluation, head);
  const request = binding?.request ?? requestFiles(files).find((item) =>
    item.value.work === work && (!evaluation || item.value.evaluation_id === evaluation));
  const requestId = binding ? text(binding.decision.value.request_id) : null;
  const actor = binding ? text(binding.decision.value.actor) : null;
  const target = binding ? text(binding.decision.value.target) : null;
  const mayProceed = checkState === "passed" && binding ? true : checkState === "failed" && binding ? false : null;
  const unknowns: WorkReconstruction["unknowns"] = [];
  if (!tip) {
    unknowns.push({ question: "the local records ref is missing", resolver: "records ref maintainer" });
  } else if (!validProof || !head || !testedCommit) {
    unknowns.push({ question: "exact-head proof is missing", resolver: "CI recorder" });
  } else if (checkState === "unknown") {
    unknowns.push({ question: "the exact-head check result is missing or inconclusive", resolver: "CI recorder" });
  } else if (checkState === "failed") {
    unknowns.push({ question: "the exact-head checks do not satisfy the gate", resolver: "change author and check owner" });
  }
  if (!binding) {
    const actors = request ? strings(request.value.allowed_actors) : [];
    unknowns.push({ question: "the exact-evaluation authorization is missing",
      resolver: actors.length ? actors.join(", ") : "Owner" });
  }
  return {
    records_revision: tip, work,
    authorization: { state: binding ? "authorized" : "unknown", actor, target,
      tested_revision: head, request_id: requestId, source: binding?.decision.path ?? null },
    checks: { state: checkState, evaluation_id: evaluation, tested_revision: testedCommit,
      total, passed, failed, skipped, badge: validProof ? text(validProof.badge) : null,
      degraded, source: proofEntry?.path ?? null },
    disposition: { may_proceed: mayProceed, reason: mayProceed === true
      ? "Exact-head proof passed and an accepted decision is bound to the same request, presentation, evaluation, and PR head."
      : mayProceed === false
        ? "The records ref contains a failed or degraded check result for the bound revision."
        : "The records ref cannot prove both authorization and the exact-head checks." },
    unknowns,
    sources: [...new Set([latest ? latestPath : null, proofEntry?.path, binding?.decision.path,
      request?.path, binding?.presentation.path])].filter((source): source is string => source !== undefined && source !== null),
  };
}
