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

## CI publication preflight

The smallest proposed publication design is a new, separately reviewed recorder job. It must not be implemented in this preflight:

1. Trigger from a trusted `workflow_run` for the exact CI run on `main` or, if the Owner accepts the weaker coverage, from a direct `push` to `main`.
2. Run only when the source CI conclusion is `success` and the workflow name and event are allow-listed.
3. Check out the repository's protected default branch, not the pull-request head, and install the Tenet package pinned by that branch's `tenet.lock`.
4. Use the base workflow's exact head and run data as the evaluation input. Do not rerun or trust code from the change under review.
5. Run `verify --record`.
6. Give only this job `contents: write`. `actions: read` is needed to read the completed run and artifact, and `checks: write` lets `verify --record` publish the recorder's Tenet check. The proposed main-only workflow does not request `pull-requests: read`; a later PR/lifecycle recorder would need it only if that broader scope is separately approved.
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

`tenet_next` in `src/mcp/index.ts` currently calls:

```text
git rev-parse --verify refs/tenet/records^{commit}
```

It does **not** fetch the remote. Publishing the ref fixes the first source failure only after the caller's clone has fetched it, for example through `tenet board --fetch` or a host-owned setup step. The Owner must choose between:

- **A. Explicit fetch:** MCP remains local/read-only and reports no records when the local ref is absent; hosts fetch before starting MCP.
- **B. MCP fetch:** MCP gains a documented records-fetch operation with the same network and origin rules as `board --fetch`; this widens MCP side effects and needs its own approval and tests.
- **C. Snapshot handoff:** the caller supplies a pinned records tip to MCP, avoiding a live fetch while preserving a reproducible read.

This preflight recommends A or C until the side-effect contract for MCP is approved.

## Where it rubs

- [R-080](../../../specs/prd/tooling.md#4-trust-and-verification) permits only declared network use; publishing and fetching must remain explicit and bounded.
- The trust assumptions require a protected-source writer, signed evidence and a person-present decision for the strongest claims. A writable GitHub token alone is not the signing authority.
- The recorder's force-with-lease protects a concurrent append but not an authorized writer that deliberately rewrites history. Publication makes the hidden ref operational; it does not make every commit authentic.
- A `workflow_run` with privileged permissions must never execute a pull-request head or an artifact's code. The job installs from the protected branch's locked package and validates only recorded data.
- A force-push to `refs/tenet/records` can move readers to a new tip. Existing immutable commits remain addressable only by known SHA; the board and MCP do not currently pin a retention receipt.
- A failed or stale push can leave a successful CI run without retained proof. The recorder already retries and reports `results not kept`, but the Owner must decide whether a publication failure is a failed required check or a degraded advisory result for this repository.
- Publishing from `main` after a merge establishes records for future work. It does not reconstruct historic PR proof, Owner decisions or review dispositions; CP-0016's old cases remain the first migration/backfill question.

## Resolution

1. **Stop:** do not add a workflow, grant `contents: write`, or push the records ref under this preflight.
2. The Owner chooses the trust/trigger shape:
   - publish after successful CI for every `main` push;
   - publish all completed CI runs, including pull requests, from a protected `workflow_run`; or
   - defer publication and retain the current unavailable-board outcome.
3. The Owner chooses the MCP reader model: explicit fetch, MCP fetch, or pinned snapshot.
4. The Owner decides whether a failed records publication blocks merge, degrades the proof card, or is advisory in this repository.
5. The Owner chooses a signing source and whether every published root/append must carry signed evidence.
6. Only after those decisions, a separate implementation PR may add the workflow and permission, publish an empty/root records commit, and prove reader behavior and force-with-lease recovery without touching the five-case frozen answer key.

## Completeness checklist

- [x] Names the current writer and exact ref
- [x] States the proposed CI trigger and `contents: write` permission
- [x] Explains `board --fetch` and MCP read behavior separately
- [x] Names signing, privileged-workflow, force-push and missing-publication risks
- [x] Names the missing historical/backfill boundary
- [x] Names the Owner as the lowest level that can approve the publication permission
- [x] Lists `stop` as the first option
