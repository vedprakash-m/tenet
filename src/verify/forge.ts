import { jcs, sha256 } from "../core/hash.js";
import type { TestRuns } from "../core/readiness-runs.js";
import { actionsAppId } from "../policy/modes.js";
import { parseDecisionReply, type DecisionAnswerEvent } from "./decisions.js";
import { bundleLimit, readArtifact, type BundleData } from "./bundle.js";
import { readReadinessRuns } from "./readiness-history.js";

export type PullRequest = {
  number: number;
  body: string;
  head: string;
  base: string;
  sourceId?: string;
  url?: string;
  headRepository?: string;
  baseRepository?: string;
  updatedAt?: string;
  title?: string;
  createdAt?: string;
  /** Null means the forge confirms the description has never been edited. */
  lastEditedAt?: string | null;
  author?: string;
  mergedAt?: string;
  mergedBy?: string;
  mergeCommit?: string;
  /** Absent when the forge did not say. */
  state?: "open" | "closed";
};
export type WorkflowRun = {
  id: string; attempt: number; workflow: string; head: string; repository: string; startedAt: string;
  /** The workflow file, such as `.github/workflows/tenet-tests.yml`, when the forge reports it. */
  path?: string;
  /** The forge-reported branch names used to prove a default-branch tip. */
  branch?: string;
  default_branch?: string;
  event?: string;
  conclusion?: string;
};
export type Conclusion = "success" | "neutral" | "failure";
export type BundleJob = { job: string; index: number; attempt: number };
export type DownloadedArtifact = { id: string; name: string; url?: string };
export type Downloaded = {
  total: number;
  missing: number;
  bundles: BundleData[];
  artifacts?: DownloadedArtifact[];
  expiredAt?: string;
};
export type PullRequestReview = {
  id: string;
  state: string;
  commit: string;
  submittedAt: string;
  actor: string;
  contentDigest: string;
  url?: string;
};
export type ExternalHoldoutCheck = { id: number; passed: boolean };

export interface ForgeAdapter {
  findPullRequests(head: string): Promise<PullRequest[]>;
  getPullRequest(number: number): Promise<PullRequest>;
  upsertCheckRun(check: { head: string; conclusion: Conclusion; summary: string }): Promise<void>;
  downloadBundles(run: WorkflowRun): Promise<Downloaded>;
  jobReran?(run: WorkflowRun, job: BundleJob, artifactCreatedAt?: string): Promise<boolean | null>;
  latestRun(head: string, workflow: string): Promise<WorkflowRun | null>;
  externalHoldoutCheck?(head: string, name: string, appId: number): Promise<ExternalHoldoutCheck | null>;
  defaultBranchTestRuns?(branch: string, workflow: string, at: Date): Promise<TestRuns>;
  pullRequestCommitters?(number: number): Promise<string[]>;
  pullRequestReviews?(number: number): Promise<PullRequestReview[]>;
  postDecisionRequest?(number: number, markdown: string): Promise<{ visible_source_id: string; presented_at: string }>;
}
export type ForgeRequest = (method: string, resource: string, body?: unknown) => Promise<{ status: number; data: unknown }>;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}
function text(value: unknown): string { return typeof value === "string" ? value : ""; }

export function workflowRun(value: unknown): WorkflowRun {
  const raw = object(value);
  const repo = object(raw.repository);
  const id = raw.id;
  const attempt = raw.run_attempt;
  const workflow = text(raw.name);
  const head = text(raw.head_sha);
  const repository = text(repo.full_name);
  const startedAt = text(raw.run_started_at) || text(raw.created_at);
  if (typeof id !== "number" && typeof id !== "string" || !/^\d+$/.test(String(id)) ||
    typeof attempt !== "number" || !Number.isInteger(attempt) || attempt < 1 ||
    !workflow || !/^[a-f0-9]{40,64}$/.test(head) || !repository || !Number.isFinite(Date.parse(startedAt))) {
    throw new Error("invalid workflow run metadata");
  }
  const path = workflowFile(text(raw.path));
  const branch = text(raw.head_branch);
  const defaultBranch = text(repo.default_branch);
  const event = text(raw.event);
  const conclusion = text(raw.conclusion);
  return { id: String(id), attempt, workflow, head, repository, startedAt, ...(path ? { path } : {}),
    ...(branch ? { branch } : {}), ...(defaultBranch ? { default_branch: defaultBranch } : {}),
    ...(event ? { event } : {}), ...(conclusion ? { conclusion } : {}) };
}

/** The workflow file a forge path names, without any `@ref` suffix. */
function workflowFile(value: string): string {
  return value.replace(/@.*$/, "");
}

/**
 * Whether a run belongs to the configured test workflow. `ci.test_workflow` may name the
 * workflow (`Tenet tests`) or its file (`.github/workflows/tenet-tests.yml`, or the bare
 * `tenet-tests.yml`); `tenet init` writes the file path. A configured file matches only the
 * run's file, never its name, so another workflow cannot claim the file path as its name.
 */
export function matchesWorkflow(run: { workflow: string; path?: string }, configured: string): boolean {
  const file = configuredWorkflowFile(configured);
  return file === undefined ? run.workflow === configured : run.path === file;
}

/** The workflow file `ci.test_workflow` names, or undefined when it names the workflow instead. */
export function configuredWorkflowFile(configured: string): string | undefined {
  if (!/\.ya?ml$/.test(configured)) return undefined;
  return configured.startsWith(".github/") ? configured : `.github/workflows/${configured}`;
}

function pullRequest(value: unknown): PullRequest {
  const raw = object(value);
  const head = text(object(raw.head).sha);
  const base = text(object(raw.base).sha);
  const sourceId = raw.id;
  const number = raw.number;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1 ||
      !/^[a-f0-9]{40,64}$/.test(head) || !/^[a-f0-9]{40,64}$/.test(base)) throw new Error("invalid pull request metadata");
  const url = text(raw.html_url);
  const headRepository = text(object(object(raw.head).repo).full_name);
  const baseRepository = text(object(object(raw.base).repo).full_name);
  const updatedAt = text(raw.updated_at);
  const title = text(raw.title);
  const createdAt = text(raw.created_at);
  const author = text(object(raw.user).login);
  const mergedAt = text(raw.merged_at);
  const mergedBy = text(object(raw.merged_by).login);
  const mergeCommit = text(raw.merge_commit_sha);
  return { number, head, base, body: text(raw.body),
    ...(typeof sourceId === "number" && Number.isSafeInteger(sourceId) && sourceId > 0 ? { sourceId: String(sourceId) } : {}),
    ...(url ? { url } : {}), ...(headRepository ? { headRepository } : {}),
    ...(baseRepository ? { baseRepository } : {}), ...(author ? { author } : {}),
    ...(Number.isFinite(Date.parse(updatedAt)) ? { updatedAt } : {}),
    ...(title ? { title } : {}),
    ...(Number.isFinite(Date.parse(createdAt)) ? { createdAt } : {}),
    ...(Number.isFinite(Date.parse(mergedAt)) ? { mergedAt } : {}),
    ...(mergedBy ? { mergedBy } : {}),
    ...(/^[a-f0-9]{40,64}$/.test(mergeCommit) ? { mergeCommit } : {}),
    ...(raw.state === "open" || raw.state === "closed" ? { state: raw.state } : {}) };
}

export class GitHubForge implements ForgeAdapter {
  private readonly prefix: string;
  constructor(private readonly repository: string, private readonly request: ForgeRequest) {
    const parts = repository.split("/");
    if (parts.length !== 2 || parts.some((part) => !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(part))) {
      throw new Error("invalid GitHub repository");
    }
    this.prefix = `/repos/${repository}`;
  }

  private async call(method: string, resource: string, body?: unknown): Promise<unknown> {
    const response = await this.request(method, this.prefix + resource, body);
    if (response.status < 200 || response.status >= 300) throw new Error(`GitHub returned ${response.status}`);
    return response.data;
  }

  private async pages(resource: string, key?: string): Promise<unknown[]> {
    const result: unknown[] = [];
    for (let page = 1; ; page += 1) {
      const response = await this.call("GET", `${resource + (resource.includes("?") ? "&" : "?")}per_page=100&page=${page}`);
      const entries = key ? object(response)[key] : response;
      if (!Array.isArray(entries)) throw new Error("GitHub returned an invalid list");
      result.push(...entries);
      if (entries.length < 100) return result;
    }
  }


  async decisionCapture(run: WorkflowRun, captured: unknown): Promise<{
    number: number; event: DecisionAnswerEvent;
  } | null> {
    if (run.repository !== this.repository || run.workflow !== "Tenet decision capture") return null;
    const trusted = object(await this.call("GET", "/actions/runs/" + run.id));
    if (trusted.path !== ".github/workflows/tenet-decision-capture.yml" || trusted.conclusion !== "success" ||
        Number(trusted.run_attempt) !== run.attempt || object(trusted.repository).full_name !== this.repository ||
        trusted.head_sha !== run.head) return null;
    const payload = object(captured);
    if (object(payload.repository).full_name !== this.repository) return null;
    const action = text(payload.action);
    const isReview = trusted.event === "pull_request_review";
    if (!isReview && trusted.event !== "issue_comment") return null;
    const source = object(isReview ? payload.review : payload.comment);
    const change = object(isReview ? payload.pull_request : payload.issue);
    const number = change.number;
    const id = source.id;
    if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1 ||
        typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) return null;
    if (isReview) {
      if (!["submitted", "edited", "dismissed"].includes(action)) return null;
      const review = object(await this.call("GET", "/pulls/" + number + "/reviews/" + id));
      const actor = text(object(review.user).login);
      const state = text(source.state).toLowerCase();
      const revision = text(review.commit_id);
      const submitted = text(review.submitted_at);
      if (review.id !== id || !actor || actor !== object(source.user).login ||
          revision !== source.commit_id || submitted !== source.submitted_at ||
          !Number.isFinite(Date.parse(submitted)) || !/^[a-f0-9]{40,64}$/.test(revision) || !state) return null;
      const changed = text(review.body) !== text(source.body) || state !== text(review.state).toLowerCase();
      const observationOnly = action !== "submitted" || changed;
      if (action === "submitted" && object(trusted.actor).login !== actor) return null;
      return { number, event: {
        kind: "pull_request_review", repository: this.repository, source_id: String(id),
        actor_login: actor, reviewed_commit: revision, created_at: submitted, state,
        edited: observationOnly, ...(observationOnly ? { observed_at: run.startedAt } : {}),
        content_digest: "sha256:" + sha256(jcs({ state, revision, submitted, action, body: text(source.body) })),
      } };
    }
    if (!["created", "edited"].includes(action) || !change.pull_request) return null;
    const comment = object(await this.call("GET", "/issues/comments/" + id));
    const actor = text(object(comment.user).login);
    const created = text(comment.created_at);
    const updated = text(source.updated_at);
    const liveUpdate = text(comment.updated_at);
    const body = text(source.body);
    const issueUrl = new URL(text(comment.issue_url));
    if (issueUrl.pathname !== this.prefix + "/issues/" + number || comment.id !== id ||
        !actor || actor !== object(source.user).login || created !== source.created_at ||
        !Number.isFinite(Date.parse(created)) || !Number.isFinite(Date.parse(updated)) ||
        !(Date.parse(liveUpdate) >= Date.parse(updated)) ||
        (liveUpdate === updated && body !== text(comment.body)) ||
        !parseDecisionReply(body)) return null;
    const edited = action === "edited" || created !== updated || liveUpdate !== updated;
    if (!edited && object(trusted.actor).login !== actor) return null;
    return { number, event: {
      kind: "issue_comment", repository: this.repository, source_id: String(id), actor_login: actor,
      body, created_at: created, edited, ...(edited ? { observed_at: updated } : {}),
      content_digest: "sha256:" + sha256(jcs({ body, updated })),
    } };
  }

  async findPullRequests(head: string): Promise<PullRequest[]> {
    return Promise.all((await this.pages(`/commits/${encodeURIComponent(head)}/pulls`)).map((value) => this.readPull(value)));
  }

  async getPullRequest(number: number): Promise<PullRequest> {
    if (!Number.isSafeInteger(number) || number < 1) throw new Error("invalid pull request number");
    return this.readPull(await this.call("GET", `/pulls/${number}`));
  }

  private async readPull(value: unknown): Promise<PullRequest> {
    const pull: PullRequest = { ...pullRequest(value), lastEditedAt: "unknown" };
    const id = text(object(value).node_id);
    if (!pull.mergedAt || !id) return pull;
    // Read the body and edit time together so an edit between requests cannot authenticate a different body.
    const response = await this.request("POST", "/graphql", {
      query: `query TenetPullDescription($id: ID!) {
        node(id: $id) {
          ... on PullRequest { id body lastEditedAt userContentEdits(first: 1) { totalCount } }
        }
      }`,
      variables: { id },
    }).catch(() => null);
    if (response?.status !== 200) return pull;
    const payload = object(response.data);
    const node = object(object(payload.data).node);
    if (payload.errors || node.id !== id || typeof node.body !== "string") return pull;
    const edit = node.lastEditedAt;
    if (typeof edit === "string" && Number.isFinite(Date.parse(edit))) {
      return { ...pull, body: node.body, lastEditedAt: edit };
    }
    if (edit === null && object(node.userContentEdits).totalCount === 0) {
      return { ...pull, body: node.body, lastEditedAt: null };
    }
    return pull;
  }

  async pullRequestCommitters(number: number): Promise<string[]> {
    if (!Number.isSafeInteger(number) || number < 1) throw new Error("invalid pull request number");
    const commits = await this.pages(`/pulls/${number}/commits`);
    return [...new Set(commits.flatMap((commit) => ["author", "committer"].flatMap((field) => {
      const login = text(object(object(commit)[field]).login);
      return login ? [login] : [];
    })))];
  }

  async pullRequestReviews(number: number): Promise<PullRequestReview[]> {
    if (!Number.isSafeInteger(number) || number < 1) throw new Error("invalid pull request number");
    return (await this.pages(`/pulls/${number}/reviews`)).flatMap((value) => {
      const raw = object(value);
      const id = raw.id;
      const state = text(raw.state);
      const commit = text(raw.commit_id);
      const submittedAt = text(raw.submitted_at);
      const actor = text(object(raw.user).login);
      if (state === "PENDING") return [];
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 || !state ||
          !/^[a-f0-9]{40,64}$/.test(commit) || !actor || !Number.isFinite(Date.parse(submittedAt))) {
        throw new Error("invalid pull request review metadata");
      }
      const url = text(raw.html_url);
      const body = text(raw.body);
      return [{
        id: String(id), state, commit, submittedAt, actor,
        contentDigest: "sha256:" + sha256(jcs({ id, state, commit, submittedAt, actor, body })),
        ...(url ? { url } : {}),
      }];
    });
  }

  async postDecisionRequest(number: number, markdown: string): Promise<{ visible_source_id: string; presented_at: string }> {
    if (!Number.isSafeInteger(number) || number < 1) throw new Error("invalid pull request number");
    const comment = object(await this.call("POST", `/issues/${number}/comments`, { body: markdown }));
    return { visible_source_id: String(comment.id ?? ""), presented_at: text(comment.created_at) };
  }

  async externalHoldoutCheck(head: string, name: string, appId: number): Promise<ExternalHoldoutCheck | null> {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head) || !name ||
        !Number.isSafeInteger(appId) || appId <= 0 || appId === actionsAppId) return null;
    const query = new URLSearchParams({ check_name: name, app_id: String(appId), filter: "all", per_page: "100" });
    const list = object(await this.call("GET", `/commits/${head}/check-runs?${query}`));
    if (!Array.isArray(list.check_runs) || list.total_count !== list.check_runs.length) return null;
    const rows: Array<{ id: number; status: string; conclusion: string; completedAt: string }> = [];
    for (const value of list.check_runs) {
      const row = object(value);
      const app = object(row.app);
      const slug = text(app.slug);
      const id = row.id;
      if (row.head_sha !== head || row.name !== name || app.id !== appId ||
          !slug || slug.toLowerCase() === "github-actions" ||
          typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return null;
      rows.push({ id, status: text(row.status), conclusion: text(row.conclusion), completedAt: text(row.completed_at) });
    }
    rows.sort((a, b) => b.id - a.id);
    const newest = rows[0];
    if (!newest || newest.id === rows[1]?.id || newest.status !== "completed" ||
        !newest.conclusion || !Number.isFinite(Date.parse(newest.completedAt))) return null;
    return { id: newest.id, passed: newest.conclusion === "success" };
  }

  async upsertCheckRun(check: { head: string; conclusion: Conclusion; summary: string }): Promise<void> {
    const runs = await this.pages(`/commits/${encodeURIComponent(check.head)}/check-runs?check_name=Tenet&filter=all`, "check_runs");
    const existing = runs.map(object).find((entry) => entry.name === "Tenet" && entry.head_sha === check.head && typeof entry.id === "number");
    const body = { name: "Tenet", status: "completed", conclusion: check.conclusion, output: { title: "Tenet", summary: check.summary } };
    if (existing) await this.call("PATCH", `/check-runs/${String(existing.id)}`, body);
    else await this.call("POST", "/check-runs", { ...body, head_sha: check.head });
  }

  defaultBranchTestRuns(branch: string, workflow: string, at: Date): Promise<TestRuns> {
    return readReadinessRuns({
      repository: this.repository, branch, at,
      read: (resource) => this.call("GET", resource),
      matches: (row) => matchesWorkflow({ workflow: text(row.name), path: workflowFile(text(row.path)) }, workflow),
    });
  }

  async latestRun(head: string, workflow: string): Promise<WorkflowRun | null> {
    const candidates = (await this.pages(`/actions/runs?head_sha=${encodeURIComponent(head)}&status=completed`, "workflow_runs"))
      .filter((row) => matchesWorkflow({ workflow: text(object(row).name), path: workflowFile(text(object(row).path)) }, workflow))
      .map(workflowRun)
      .filter((run) => run.head === head && run.repository === this.repository);
    return candidates.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt) || b.attempt - a.attempt)[0] ?? null;
  }

  async downloadBundles(run: WorkflowRun): Promise<Downloaded> {
    if (run.repository !== this.repository || !/^\d+$/.test(run.id)) throw new Error("workflow belongs to another repository");
    const entries = (await this.pages(`/actions/runs/${run.id}/artifacts`, "artifacts"))
      .map(object).filter((entry) => text(entry.name).startsWith("tenet-bundle-"));
    const result: Downloaded = { total: entries.length, missing: 0, bundles: [], artifacts: [] };
    for (const artifact of entries) {
      if (artifact.expired === true) {
        result.missing += 1;
        const expiry = text(artifact.created_at);
        if (Number.isFinite(Date.parse(expiry))) result.expiredAt = expiry.slice(0, 10);
        continue;
      }
      if (typeof artifact.id !== "number" || !Number.isSafeInteger(artifact.id) || artifact.id < 1 ||
          typeof artifact.size_in_bytes !== "number" || artifact.size_in_bytes > bundleLimit) throw new Error("invalid artifact metadata or size");
      let buffer: Buffer | undefined;
      for (let attempt = 0; attempt < 3 && !buffer; attempt += 1) {
        try {
          const raw = await this.call("GET", `/actions/artifacts/${artifact.id}/zip`);
          if (Buffer.isBuffer(raw)) buffer = raw;
        } catch (error) {
          if (error instanceof RangeError) throw error;
        }
      }
      if (!buffer) { result.missing += 1; continue; }
      const data = readArtifact(buffer);
      const created = text(artifact.created_at);
      result.bundles.push(Number.isFinite(Date.parse(created)) ? { ...data, artifact_created_at: created } : data);
      const source: DownloadedArtifact = { id: String(artifact.id), name: text(artifact.name) };
      const url = text(artifact.url);
      result.artifacts?.push(url ? { ...source, url } : source);
    }
    return result;
  }

  async jobReran(run: WorkflowRun, job: BundleJob, _artifactCreatedAt?: string): Promise<boolean | null> {
    if (run.repository !== this.repository || !/^\d+$/.test(run.id) || job.attempt < 1 || job.attempt > run.attempt) return null;
    if (job.attempt === run.attempt) return false;
    const jobs = async (attempt: number) => (await this.pages(`/actions/runs/${run.id}/attempts/${attempt}/jobs`, "jobs"))
      .map(object);
    const matching = (rows: Record<string, unknown>[]) => rows.filter((row) => {
      const name = text(row.name);
      return name === job.job || name.startsWith(`${job.job} (`);
    });
    const exact = (rows: Record<string, unknown>[]) => rows.filter((row) => text(row.name) === job.job);
    for (let attempt = job.attempt + 1; attempt <= run.attempt; attempt += 1) {
      const rows = await jobs(attempt);
      const exactRows = exact(rows);
      const selected = exactRows.length ? exactRows : matching(rows);
      if (selected.length === 0 || exactRows.length > 1) return null;
      // Matrix names and upload timing do not bind the bundle to a shard; every matching row must agree.
      const states = selected.map((row): boolean | null => {
        if (row.head_sha !== undefined && text(row.head_sha) !== run.head) return null;
        if (row.run_attempt !== undefined && row.run_attempt !== attempt) return null;
        const created = Date.parse(text(row.created_at));
        const started = Date.parse(text(row.started_at));
        return Number.isFinite(created) && Number.isFinite(started) ? started >= created : null;
      });
      if (states.includes(null)) return null;
      if (new Set(states).size !== 1) return null;
      if (states[0] === true) return true;
    }
    return false;
  }
}

export function githubRequest(token: string, server = "https://api.github.com", fetcher: typeof fetch = fetch): ForgeRequest {
  const root = new URL(server);
  if (root.protocol !== "https:" || root.username || root.password) throw new Error("invalid GitHub API endpoint");
  return async (method, resource, body) => {
    const apiRoot = root.href.replace(/\/$/, "");
    const url = new URL((resource === "/graphql" ? apiRoot.replace(/\/api\/v3$/, "/api") : apiRoot) + resource);
    const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json" };
    let response = await fetcher(url, { method, headers, redirect: "manual",
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    const artifact = resource.endsWith("/zip");
    if (artifact && response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new Error("GitHub did not return an artifact location");
      const download = new URL(location, url);
      if (download.protocol !== "https:" || download.username || download.password) throw new Error("invalid artifact download URL");
      response = await fetcher(download, { redirect: "error", signal: AbortSignal.timeout(30_000) });
    }
    if (!response.ok) return { status: response.status, data: null };
    if (!artifact) return { status: response.status, data: await response.json() };
    const chunks: Buffer[] = [];
    let bytes = 0;
    if (!response.body) throw new Error("artifact response is empty");
    const reader = response.body.getReader();
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        bytes += next.value.length;
        if (bytes > bundleLimit) { await reader.cancel(); throw new RangeError("artifact exceeds 50 MB"); }
        chunks.push(Buffer.from(next.value));
      }
    } finally { reader.releaseLock(); }
    return { status: response.status, data: Buffer.concat(chunks) };
  };
}

export type LifecycleAction = "ready_for_review" | "converted_to_draft" | "closed";
export type LifecycleIdentity = {
  repository: string; pr: number; action: LifecycleAction; head_sha: string; at: string;
};
export type LifecycleDelivery = LifecycleIdentity & {
  delivery: string; attempt: number; merged?: boolean; resource_url?: string;
};
export type ForgeFacts = Omit<LifecycleDelivery, "at" | "merged"> & { recorded_at: string; signed: false };
export type ObservationReason = "no-work-stream" | "stale-forge-event" | "illegal-destination";
export type ForgeObservation = {
  kind: "forge-observation"; schema_version: 1;
  data: { reason: ObservationReason; forge: ForgeFacts };
};

export function lifecycleDelivery(value: unknown, env: NodeJS.ProcessEnv): LifecycleDelivery | null {
  const raw = object(value);
  const action = raw.action;
  if (action !== "ready_for_review" && action !== "converted_to_draft" && action !== "closed") return null;
  const request = object(raw.pull_request);
  const pr = raw.number ?? request.number;
  const repository = text(object(raw.repository).full_name);
  const head_sha = text(object(request.head).sha);
  const at = text(request.updated_at);
  const delivery = env.GITHUB_RUN_ID ?? "";
  const attempt = Number(env.GITHUB_RUN_ATTEMPT);
  if (typeof pr !== "number" || !Number.isSafeInteger(pr) || pr < 1 || !repository ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head_sha) || !/^\d+$/.test(delivery) ||
      !Number.isSafeInteger(attempt) || attempt < 1 ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(at) || !Number.isFinite(Date.parse(at))) {
    throw new Error("invalid trusted forge lifecycle delivery");
  }
  const resource_url = text(request.html_url);
  return { repository, pr, action, head_sha, at, delivery, attempt,
    ...(typeof request.merged === "boolean" ? { merged: request.merged } : {}),
    ...(resource_url ? { resource_url } : {}) };
}

export function lifecycleIdentity(delivery: LifecycleDelivery): LifecycleIdentity {
  const { repository, pr, action, head_sha, at } = delivery;
  return { repository, pr, action, head_sha, at };
}

export function forgeFacts(delivery: LifecycleDelivery, recorded_at: string): ForgeFacts {
  const { repository, pr, action, head_sha, attempt, resource_url } = delivery;
  return { repository, pr, action, delivery: delivery.delivery, attempt, head_sha, recorded_at, signed: false,
    ...(resource_url ? { resource_url } : {}) };
}

export function observationPath(delivery: LifecycleDelivery): string {
  return "observations/pr-" + delivery.pr + "/" + sha256(jcs(lifecycleIdentity(delivery))) + ".json";
}

export function observationRecord(delivery: LifecycleDelivery, reason: ObservationReason, recordedAt: string): ForgeObservation {
  return { kind: "forge-observation", schema_version: 1, data: { reason, forge: forgeFacts(delivery, recordedAt) } };
}

export function lifecycleDestination(delivery: LifecycleDelivery): "define" | "verify" | "integrate" | null {
  if (delivery.action === "ready_for_review") return "verify";
  if (delivery.action === "converted_to_draft") return "define";
  return delivery.merged === true ? "integrate" : null;
}

export function staleLifecycleDelivery(
  delivery: LifecycleDelivery,
  current: { head_sha?: string; time?: string },
): boolean {
  return (current.head_sha !== undefined && current.head_sha !== delivery.head_sha) ||
    (current.time !== undefined && Date.parse(delivery.at) < Date.parse(current.time));
}
