import { git } from "../core/git.js";
import { loadPolicy } from "../policy/index.js";
import type { ProofCard } from "../types/generated.js";
import type { BundleData, VerifyDeps } from "./bundle.js";
import { renderCheckSummary } from "./card.js";
import {
  matchesWorkflow,
  type Downloaded,
  type ForgeAdapter,
  type PullRequest,
  type PullRequestReview,
  type WorkflowRun,
} from "./forge.js";
import { record } from "./record.js";
import { keepRecord, type RecordsSnapshot, type RecordsStore } from "./records.js";

export type HistoricalForge = ForgeAdapter & {
  pullRequestReviews(number: number): Promise<PullRequestReview[]>;
};

export type BackfillMetadata = {
  state: "backfilled";
  reason: "records-publication-not-present-at-merge";
  strength: {
    provenance: "ci";
    independence: "self";
  };
  pull_request: {
    repository: string;
    number: number;
    source_id: string;
    final_head: string;
    head_repository: string;
    base: string;
    base_repository: string;
    merge_commit: string;
    merged_at: string;
    merged_by: string | null;
    source_url: string | null;
  };
  ci: {
    repository: string;
    run: string;
    attempt: number;
    workflow: string;
    workflow_path: string | null;
    head: string;
    started_at: string;
    artifacts: Array<{ id: string; name: string; source_url: string | null }>;
  };
  reviews: Array<{
    id: string;
    state: string;
    reviewed_commit: string;
    submitted_at: string;
    actor: string;
    content_digest: string;
    source_url: string | null;
  }>;
};

export type BackfilledProofCard = ProofCard & { "x-backfilled": BackfillMetadata };

export type BackfillResult = {
  pr: number;
  work: string;
  evaluation_id: string;
  conclusion: "success" | "neutral" | "failure";
  wrote: boolean;
  dry_run: boolean;
  card: BackfilledProofCard;
};

export type HistoricalEvidence = {
  pr: PullRequest;
  run: WorkflowRun;
  downloaded: Downloaded;
  reviews: PullRequestReview[];
};

function safeRepository(repository: string): string {
  const parts = repository.split("/");
  if (parts.length !== 2 || parts.some((part) => !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(part))) {
    throw new Error("invalid GitHub repository");
  }
  return repository;
}

export function repositoryFromRemote(value: string): string {
  const https = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(value);
  const ssh = /^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/.exec(value);
  const match = https ?? ssh;
  if (!match?.[1] || !match[2]) throw new Error("origin is not a GitHub repository remote");
  return safeRepository(`${match[1]}/${match[2]}`);
}

function requireHistoricalPullRequest(repository: string, pr: PullRequest): void {
  if (!pr.sourceId) throw new Error("pull request source identity is missing");
  if (!pr.headRepository) throw new Error("pull request head repository identity is missing");
  if (!pr.baseRepository) throw new Error("pull request base repository identity is missing");
  if (pr.baseRepository !== repository) {
    throw new Error("pull request base belongs to another repository");
  }
  if (!pr.mergedAt || !Number.isFinite(Date.parse(pr.mergedAt)) ||
      !pr.mergeCommit || !/^[a-f0-9]{40,64}$/.test(pr.mergeCommit)) {
    throw new Error("pull request has no surviving merge evidence");
  }
}

function verifyBundle(bundle: BundleData["bundle"], repository: string, pr: PullRequest, run: WorkflowRun): void {
  if (bundle["x-repository"] !== repository ||
      (bundle.pr !== undefined && bundle.pr !== pr.number) ||
      bundle.run.id !== run.id || bundle.run.attempt < 1 || bundle.run.attempt > run.attempt ||
      bundle.run.workflow !== run.workflow ||
      bundle.tested.kind !== "head" ||
      bundle.tested.commit !== pr.head || bundle.tested.head !== pr.head ||
      bundle.tested.base !== pr.base) {
    throw new Error("historical bundle identity does not match the merged pull request");
  }
}

export function validateHistoricalEvidence(
  repository: string,
  pr: PullRequest,
  run: WorkflowRun,
  downloaded: Downloaded,
): void {
  requireHistoricalPullRequest(repository, pr);
  if (run.repository !== repository || run.head !== pr.head) {
    throw new Error("workflow run does not match the pull request final head");
  }
  if (downloaded.missing !== 0 || downloaded.total === 0 ||
      downloaded.bundles.length !== downloaded.total ||
      downloaded.artifacts?.length !== downloaded.total) {
    throw new Error("historical workflow artifacts are incomplete");
  }
  for (const { bundle } of downloaded.bundles) verifyBundle(bundle, repository, pr, run);
}

function evidenceFailure(card: ProofCard): string | null {
  if (card.tests.report !== "ok") return `test report is ${card.tests.report}`;
  const refused = card.degraded.find((reason) =>
    reason.startsWith("not checked:") ||
    reason === "waiting for tests" ||
    reason === "merge-candidate-stale" ||
    reason === "results not kept");
  return refused ?? null;
}

export function validateHistoricalCard(
  pr: PullRequest,
  card: ProofCard,
): void {
  if (card.tested.kind !== "head" || card.tested.commit !== pr.head ||
      card.tested.head !== pr.head || card.tested.base !== pr.base) {
    throw new Error("backfilled proof card does not bind the pull request final head and base");
  }
  const failure = evidenceFailure(card);
  if (failure) throw new Error(`historical evidence is incomplete: ${failure}`);
}

function metadata(repository: string, evidence: HistoricalEvidence): BackfillMetadata {
  const { pr, run, downloaded, reviews } = evidence;
  if (!pr.mergedAt || !pr.mergeCommit || !pr.sourceId ||
      !pr.headRepository || !pr.baseRepository) {
    throw new Error("pull request merge evidence is incomplete");
  }
  const cutoff = Date.parse(pr.mergedAt);
  return {
    state: "backfilled",
    reason: "records-publication-not-present-at-merge",
    strength: { provenance: "ci", independence: "self" },
    pull_request: {
      repository, number: pr.number, source_id: pr.sourceId,
      final_head: pr.head, head_repository: pr.headRepository,
      base: pr.base, base_repository: pr.baseRepository,
      merge_commit: pr.mergeCommit, merged_at: pr.mergedAt,
      merged_by: pr.mergedBy ?? null, source_url: pr.url ?? null,
    },
    ci: {
      repository: run.repository, run: run.id, attempt: run.attempt,
      workflow: run.workflow, workflow_path: run.path ?? null,
      head: run.head, started_at: run.startedAt,
      artifacts: [...(downloaded.artifacts ?? [])]
        .sort((left, right) => left.id.localeCompare(right.id) || left.name.localeCompare(right.name))
        .map((artifact) => ({
          id: artifact.id, name: artifact.name, source_url: artifact.url ?? null,
        })),
    },
    reviews: [...reviews]
      .filter((review) => Date.parse(review.submittedAt) <= cutoff)
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((review) => ({
        id: review.id, state: review.state, reviewed_commit: review.commit,
        submitted_at: review.submittedAt, actor: review.actor,
        content_digest: review.contentDigest, source_url: review.url ?? null,
      })),
  };
}

export function markBackfilled(
  card: ProofCard,
  repository: string,
  evidence: HistoricalEvidence,
): BackfilledProofCard {
  const degradation = "historical backfill (lower strength)";
  const note = "Backfilled from surviving CI artifacts and forge merge/review identities; no evidence was reconstructed.";
  return {
    ...card,
    badge: "advisory",
    degraded: [...new Set([...card.degraded, degradation])],
    why: [...card.why, { text: note, class: "host" }],
    "x-backfilled": metadata(repository, evidence),
  };
}

class MemoryRecords implements RecordsStore {
  private tip: string | null = null;
  private files: Record<string, string> = {};

  async read(): Promise<RecordsSnapshot> {
    return { tip: this.tip, files: { ...this.files } };
  }

  async write(snapshot: RecordsSnapshot, files: Record<string, string>): Promise<boolean> {
    if (snapshot.tip !== this.tip) return false;
    this.files = { ...this.files, ...files };
    this.tip = String(Object.keys(this.files).length);
    return true;
  }
}

async function ensureCommit(cwd: string, oid: string): Promise<void> {
  try { await git(["cat-file", "-e", `${oid}^{commit}`], { cwd }); }
  catch { await git(["fetch", "--no-tags", "--filter=blob:none", "origin", oid], { cwd }); }
}

function replayForge(forge: HistoricalForge, evidence: HistoricalEvidence): ForgeAdapter {
  const { pr, run, downloaded } = evidence;
  return {
    findPullRequests: async () => [pr],
    getPullRequest: async (number) => {
      if (number !== pr.number) throw new Error("historical pull request identity differs");
      return pr;
    },
    latestRun: async () => run,
    downloadBundles: async () => downloaded,
    upsertCheckRun: async () => {},
    ...(forge.jobReran ? { jobReran: forge.jobReran.bind(forge) } : {}),
    ...(forge.pullRequestCommitters
      ? { pullRequestCommitters: forge.pullRequestCommitters.bind(forge) }
      : {}),
  };
}

export async function writeBackfilledRecord(
  records: RecordsStore,
  evidence: HistoricalEvidence,
  card: BackfilledProofCard,
  options: { dryRun: boolean },
): Promise<boolean> {
  if (options.dryRun) return false;
  const { pr, run } = evidence;
  if (!pr.mergedAt) throw new Error("pull request merge time is missing");
  return keepRecord(records, {
    work: `pr-${pr.number}`,
    run: { id: run.id, attempt: run.attempt },
    startedAt: run.startedAt,
    at: pr.mergedAt,
    card,
    rules: card.rules,
  });
}

export async function backfillPullRequest(
  repositoryInput: string,
  prNumber: number,
  deps: VerifyDeps,
  options: {
    cwd: string;
    forge: HistoricalForge;
    records: RecordsStore;
    version: string;
    dryRun: boolean;
    workflow?: string;
  },
): Promise<BackfillResult> {
  const repository = safeRepository(repositoryInput);
  if (!Number.isSafeInteger(prNumber) || prNumber < 1) throw new Error("invalid pull request number");
  const pr = await options.forge.getPullRequest(prNumber);
  requireHistoricalPullRequest(repository, pr);
  const mergedAt = pr.mergedAt;
  if (!mergedAt) throw new Error("pull request merge time is missing");
  await ensureCommit(options.cwd, pr.base);
  await ensureCommit(options.cwd, pr.head);
  const policy = await loadPolicy({ cwd: options.cwd, ref: pr.base });
  const workflow = options.workflow ?? policy.ci?.test_workflow ?? "Tenet tests";
  const run = await options.forge.latestRun(pr.head, workflow);
  if (!run || !matchesWorkflow(run, workflow)) {
    throw new Error("no complete historical run exists for the final pull request head");
  }
  const downloaded = await options.forge.downloadBundles(run);
  validateHistoricalEvidence(repository, pr, run, downloaded);
  const reviews = await options.forge.pullRequestReviews(pr.number);
  const evidence = { pr, run, downloaded, reviews };
  const evaluated = await record({
    kind: "workflow_run",
    repository,
    run,
    pulls: [pr.number],
    base: pr.base,
  }, deps, {
    cwd: options.cwd,
    forge: replayForge(options.forge, evidence),
    records: new MemoryRecords(),
    now: () => new Date(mergedAt),
    render: renderCheckSummary,
    version: options.version,
    publishCheck: false,
    ...(options.workflow ? { workflow: options.workflow } : {}),
  });
  validateHistoricalCard(pr, evaluated.card);
  const card = markBackfilled(evaluated.card, repository, evidence);
  const wrote = await writeBackfilledRecord(options.records, evidence, card, { dryRun: options.dryRun });
  if (!options.dryRun && !wrote) throw new Error("historical proof record was not kept");
  return {
    pr: pr.number,
    work: `pr-${pr.number}`,
    evaluation_id: card.evaluation_id,
    conclusion: evaluated.conclusion,
    wrote,
    dry_run: options.dryRun,
    card,
  };
}

export async function repositoryForBackfill(
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  if (env.GITHUB_REPOSITORY) return safeRepository(env.GITHUB_REPOSITORY);
  return repositoryFromRemote((await git(["config", "--get", "remote.origin.url"], { cwd })).trim());
}
