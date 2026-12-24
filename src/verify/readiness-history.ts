import { jcs } from "../core/hash.js";
import type { TestRun, TestRuns } from "../core/readiness-runs.js";

const dayMs = 24 * 60 * 60 * 1000;
const pageSize = 100;
const maxListedRuns = 1_000;
const maxRunsRead = 50;
type Row = Record<string, unknown>;
type Read = (resource: string) => Promise<unknown>;
type ListedRun = {
  id: string;
  attempt: number;
  commit: string;
  updated: number;
  status: string;
  conclusion: string;
};

const object = (value: unknown): Row => value && typeof value === "object" ? value as Row : {};
const string = (value: unknown) => typeof value === "string" ? value : "";
const date = (value: unknown) => Date.parse(string(value));
const utc = (value: number) => new Date(value).toISOString().replace(/\.\d{3}Z$/, "Z");
const positiveId = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : null;

async function countedPages(read: Read, resource: string, field: string, limit: number): Promise<Row[]> {
  const rows: Row[] = [];
  const ids = new Set<string>();
  let total: number | undefined;
  for (let page = 1; ; page += 1) {
    const join = resource.includes("?") ? "&" : "?";
    const response = object(await read(`${resource}${join}per_page=${pageSize}&page=${page}`));
    const count = response.total_count;
    const entries = response[field];
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0 ||
        count >= limit || total !== undefined && total !== count ||
        !Array.isArray(entries) || entries.length !== Math.min(pageSize, count - rows.length)) {
      throw new Error("the forge listing is incomplete");
    }
    total = count;
    for (const value of entries) {
      const row = object(value);
      const id = positiveId(row.id);
      if (!id || ids.has(id)) throw new Error("the forge listing has an invalid or repeated ID");
      ids.add(id);
      rows.push(row);
    }
    if (rows.length === total) return rows;
  }
}

async function readAttempt(read: Read, run: ListedRun, attempt: number): Promise<TestRun> {
  const jobs = await countedPages(read, `/actions/runs/${run.id}/attempts/${attempt}/jobs`, "jobs", 1_000);
  if (!jobs.length) throw new Error("the attempt has no timed jobs");
  let started = Infinity;
  let ended = -Infinity;
  let ran = false;
  let passed = true;
  for (const job of jobs) {
    const start = date(job.started_at);
    const end = date(job.completed_at);
    if (String(job.run_id) !== run.id || job.run_attempt !== undefined && job.run_attempt !== attempt ||
        job.head_sha !== run.commit || job.status !== "completed" ||
        !Number.isFinite(start) || !Number.isFinite(end) || end < start || end > run.updated) {
      throw new Error("a job cannot be bound to this completed attempt");
    }
    started = Math.min(started, start);
    ended = Math.max(ended, end);
    if (job.conclusion !== "skipped") {
      ran = true;
      passed &&= job.conclusion === "success";
    }
  }
  const conclusion = attempt === run.attempt ? run.conclusion : "";
  const result = conclusion && conclusion !== "success" ? conclusion : ran && passed ? "success" : "failure";
  return { run_id: run.id, attempt, commit: run.commit, started_at: utc(started), completed_at: utc(ended), result };
}

/** Snapshot only the selected workflow on the selected repository's default branch. */
export async function readReadinessRuns(input: {
  repository: string;
  branch: string;
  at: Date;
  matches: (row: Row) => boolean;
  read: Read;
}): Promise<TestRuns> {
  const { repository, branch, matches, read } = input;
  const to = Math.floor(input.at.getTime() / 1000) * 1000;
  const initialFrom = to - 7 * dayMs;
  const window = { from: utc(initialFrom), to: utc(to) };
  const result: TestRuns = { repository, window, complete: false, runs: [] };
  const query = new URLSearchParams({ branch, created: `${utc(to - 75 * dayMs)}..${utc(to)}` });
  const list = async () => {
    const selected: ListedRun[] = [];
    const workflowIds = new Set<string>();
    for (const row of await countedPages(read, `/actions/runs?${query}`, "workflow_runs", maxListedRuns)) {
      if (!matches(row)) continue;
      const repo = string(object(row.repository).full_name).toLowerCase();
      const head = string(object(row.head_repository).full_name).toLowerCase();
      // GitHub can return a fork run with the same branch name.
      if (head && head !== repository.toLowerCase()) continue;
      const id = positiveId(row.id);
      const workflowId = positiveId(row.workflow_id);
      const attempt = row.run_attempt;
      const commit = string(row.head_sha);
      const created = date(row.created_at);
      const updated = date(row.updated_at);
      const status = string(row.status);
      const conclusion = string(row.conclusion);
      if (repo !== repository.toLowerCase() || head !== repo || row.head_branch !== branch ||
          !id || !workflowId || typeof attempt !== "number" || !Number.isSafeInteger(attempt) || attempt < 1 || attempt > 51 ||
          !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) ||
          !Number.isFinite(created) || !Number.isFinite(updated) || updated < created ||
          !["completed", "queued", "in_progress", "requested", "waiting", "pending"].includes(status) ||
          status === "completed" && !conclusion) throw new Error("the forge returned incomplete workflow metadata");
      workflowIds.add(workflowId);
      if (updated >= initialFrom) selected.push({ id, attempt, commit, updated, status, conclusion });
    }
    if (workflowIds.size > 1) throw new Error("the configured workflow name matches multiple workflows");
    return selected.sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id));
  };
  try {
    const before = await list();
    const omitted = before[maxRunsRead];
    const from = omitted ? Math.max(initialFrom, Math.floor(omitted.updated / 1000) * 1000 + 1000) : initialFrom;
    if (from > to) return result;
    for (const run of before.slice(0, maxRunsRead)) {
      const completed = run.status === "completed" ? run.attempt : run.attempt - 1;
      for (let attempt = 1; attempt <= completed; attempt += 1) {
        const row = await readAttempt(read, run, attempt);
        const end = Date.parse(row.completed_at);
        if (end >= from && end <= to) result.runs.push(row);
      }
    }
    result.window.from = utc(from);
    result.complete = jcs(before) === jcs(await list());
  } catch {
    // The newest receipt still records that this snapshot could not establish its coverage.
    result.runs = [];
  }
  return result;
}
