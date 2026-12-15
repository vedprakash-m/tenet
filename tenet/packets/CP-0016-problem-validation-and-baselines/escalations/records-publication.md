---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["refs/tenet/records", ".github/workflows/**", "src/commands/board.ts", "src/mcp/index.ts"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["refs/tenet/records"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["refs/tenet/records"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Escalation: publish this repository's Tenet records ref

> Work item: `CP-0016` · Stop signal: two cold participants could not reconstruct exact-head checks or disposition because the records source did not exist · Lowest level that can decide: Owner

## What was attempted

- The CP-0016 cold run used `main` at `54a44f05f055402521e27cf027a1a921df24e29f`.
- Both fresh Tenet-first participants ran `git rev-parse --verify refs/tenet/records`; both received exit 128 because the ref was absent.
- `tenet board --fetch` attempted to fetch `+refs/tenet/records:refs/tenet/records` and failed as `TN-INTERNAL` when the remote ref did not exist. Without `--fetch`, the board rendered only specification state: no work items and `n=0`.
- No implementation, workflow or repository permission was changed. The resulting CP-0016 cold results are evidence in [#221](https://github.com/vedprakash-m/tenet/pull/221), separate from this implementation proposal.

## What writes the ref today

The recorder implementation already knows how to create and update the ref:

- `verify --record` calls the recording path in `src/verify/record.ts`, which retains the candidate and proof through `GitRecords`.
- `src/verify/records.ts:15` names the remote `refs/tenet/records`.
- `GitRecords.tip()` uses `git ls-remote origin refs/tenet/records`, so a missing ref becomes an empty snapshot rather than a reason to skip the first record.
- `GitRecords.write()` creates a root commit for the first record, stages files through `writeRefFiles`, then pushes the commit with:

  ```text
  git push --force-with-lease=refs/tenet/records:<observed-tip> origin <commit>:refs/tenet/records
  ```

- `keepRecord()` retries a changed tip up to eight times; a force-with-lease loss returns `false`, and the recorder reports that results were not kept.
- The shipped kit includes `kit/workflows/tenet.yml`, whose `record` job checks out the default branch, installs the exact locked Tenet package, runs `verify --record`, and requests `contents: write`, `checks: write`, `pull-requests: read` and `actions: read`.

This repository currently has no `.github/workflows/tenet.yml`. Its `.github/workflows/ci.yml` runs tests and uploads a health snapshot, but never runs `verify --record`. The write code therefore exists, while this repository has not wired a trusted publisher to invoke it.

## CI publication design

The implementation adds one separately reviewed recorder workflow:

1. Trigger from a trusted `workflow_run` after any `CI` run completes. The producer generates the Tenet bundle for a successful same-repository pull request or a push to `main`.
2. Run only when the source CI conclusion is `success`, the workflow name is the configured one, and the head repository is this repository.
3. Check out the repository's protected default branch, not the pull-request head, and build that recorder. The changed repository contents are never executed by the recorder.
4. Read the exact source run and artifact. For a pull-request run, the run head is the final PR head. For a merged `main` run, the recorder resolves the PR associated with the merge commit and binds that evidence to `pr-<number>`.
5. Run `verify --record` in `TENET_RECORDS_ONLY=1` mode.
6. Give only this job `contents: write`. `actions: read` reads the completed run and artifact, `pull-requests: read` resolves the pull request associated with a source commit, and `checks: write` remains available for other recorder modes. Records-only mode does not publish a blocking Tenet check.
7. Expose signing variables and the signing key only to this job. If exact-head signed records are required, a missing signing key must not publish an apparently signed record; it must leave the record degraded or fail the recorder according to the approved rule.
8. Keep the records push in the recorder's compare-and-swap path. Do not replace it with a blind `--force`.

The required repository-write permission is `contents: write`; the current CI workflow's default read-only checkout is not sufficient. The same job also reads Actions artifacts and writes one check run, so its complete proposed permissions are `contents: write`, `actions: read` and `checks: write`. Granting these is an Owner decision because a compromised recorder, workflow expression or build input could overwrite a non-branch repository ref or publish a false check.

## Reader behavior after publication

### `board --fetch`

`src/commands/board.ts` already performs an explicit network fetch:

```text
git fetch --no-tags origin +refs/tenet/records:refs/tenet/records
```

Once the remote exists, the board reads `board/`, `works/`, `decisions/`, `observations/`, `proof/` and `rules/` from that commit. It also compares the expected records tip with the local tip and reports `TN-RECORD-TIP` on divergence. The fetch is opt-in and therefore matches the existing no-network rule.

### MCP

MCP remains local and read-only. After `board --fetch` installs the records ref, the
new `tenet_reconstruct` tool reads only that ref and returns:

- the exact evaluation's accepted decision, actor and revision;
- the exact-head test totals, badge and degradation;
- whether the action may proceed; and
- the unresolved question and responsible resolver.

The MCP tool does not fetch. The host must run `tenet board --fetch` or supply an
already fetched clone, so the network side effect remains explicit.

## Where it rubs

- [R-080](../../../specs/prd/tooling.md#4-trust-and-verification) permits only declared network use; publishing and fetching must remain explicit and bounded.
- The trust assumptions require a protected-source writer, signed evidence and a person-present decision for the strongest claims. A writable GitHub token alone is not the signing authority.
- The recorder's force-with-lease protects a concurrent append but not an authorized writer that deliberately rewrites history. An external force-push changes the authoritative remote tip; `board --fetch` follows that new tip, and a recorder that observed the old tip gets a lease rejection. Earlier commits remain addressable only by a previously pinned SHA. The protected workflow and signed receipts reduce this risk; they do not make the ref append-only at the forge boundary.
- Two source runs can finish at once. One global `tenet-records` concurrency group queues them without cancellation, and each `GitRecords.write()` still uses the remotely observed tip plus force-with-lease. If the remote changes during a write, the recorder retries from the new tip up to eight times; a successful retry appends rather than dropping the other run.
- A `workflow_run` with privileged permissions must never execute a pull-request head or an artifact's code. The job installs from the protected branch's locked package and validates only recorded data.
- A failed or stale push can leave a successful CI run without retained proof. The recorder retries and logs the failure. Its step is `continue-on-error`, it writes no Tenet check in records-only mode, and the `workflow_run` starts only after the source CI completed. A publication failure therefore cannot block the source pull request's merge; rerun or backfill is the recovery path.
- Publishing from `main` after a merge establishes records for future work. It does not reconstruct historic PR proof, Owner decisions or review dispositions; CP-0016's old cases remain the first migration/backfill question.

## Resolution

1. The Owner approves `contents: write` for the repository's records workflow. The PR remains draft until that approval.
2. The Owner chooses the signing source and confirms that a missing signing key is an explicit degraded record rather than an unsigned success.
3. After approval, the workflow publishes same-repository PR and `main` CI records from protected default-branch code.
4. The test fixture proves a fresh clone can fetch the ref, project the board, and call `tenet_reconstruct` for all four CP-0016 questions without opening GitHub.
5. Publication failure is observable and recoverable, but non-blocking; the merge gate remains the source CI.
6. A separate one-time backfill handles merged PRs whose evidence predates this workflow.

## Completeness checklist

- [x] Names the current writer and exact ref
- [x] States the CI trigger and `contents: write` permission
- [x] Explains `board --fetch` and records-only MCP read behavior separately
- [x] Names signing, privileged-workflow, force-push, concurrent-write and missing-publication behavior
- [x] Keeps publication failure outside the source merge gate
- [x] Names the missing historical/backfill boundary
- [x] Names the Owner as the lowest level that can approve the publication permission
- [x] Leaves the workflow permission with the Owner
