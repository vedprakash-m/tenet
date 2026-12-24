import { jcs, sha256 } from "../core/hash.js";
import { delegationPrefix } from "./delegation-replies.js";
import type { ForgeAdapter, WorkflowRun } from "./forge.js";
import type { RecordsStore } from "./records.js";

/** Where the forge and the records are read for what a result rests on. */
type Source = {
  forge: Pick<ForgeAdapter, "getPullRequest" | "latestRun" | "pullRequestReviews">;
  records: Pick<RecordsStore, "readObservations" | "readDelegations" | "readDecisions">;
};

export type Basis = { pr: number; head: string; workflow: string; run: WorkflowRun | null; digest: string | null };

/**
 * A digest of what may change which answers count for this pull request: its head, its reviews and the answers the
 * recorder has kept. Null when any of them cannot be read.
 */
export async function basisDigest(pr: number, { forge, records }: Source): Promise<string | null> {
  try {
    const pull = await forge.getPullRequest(pr);
    const reviews = await forge.pullRequestReviews?.(pr) ?? [];
    const snapshots = await Promise.all([records.readDecisions?.(pr), records.readObservations?.(), records.readDelegations?.()]);
    const kept = snapshots.flatMap((snapshot) => Object.keys(snapshot?.files ?? {}))
      .filter((name) => name.startsWith("observations/") || name.startsWith(delegationPrefix));
    return sha256(jcs({
      head: pull.head,
      reviews: reviews.map(({ id, state, commit, actor, contentDigest }) => [id, state, commit, actor, contentDigest]),
      kept: [...new Set(kept)].sort(),
    }));
  } catch {
    return null;
  }
}

/**
 * Whether a result made from `basis` still describes the pull request. A newer test run than the one judged also means
 * it does not. What cannot be read is not current.
 */
export async function stillCurrent(basis: Basis, source: Source): Promise<boolean> {
  if (basis.digest === null || await basisDigest(basis.pr, source) !== basis.digest) return false;
  try {
    if ((await source.forge.getPullRequest(basis.pr)).head !== basis.head) return false;
    const newest = await source.forge.latestRun(basis.head, basis.workflow);
    const { run } = basis;
    if (!newest) return true;
    if (!run) return false;
    return newest.id === run.id ? newest.attempt <= run.attempt : Date.parse(newest.startedAt) <= Date.parse(run.startedAt);
  } catch {
    return false;
  }
}
