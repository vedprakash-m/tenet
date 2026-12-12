---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: "Ved"}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Escalation: 500-document cold/warm timing remains over threshold

> Work item: `CP-0066` · Stop signal: `same failure 3 times and repeated timing attempts` · Lowest level that can decide: `agent or environment`

## What was attempted

- Reran the targeted 500-document check test multiple times on `flash/lint-quality`.
- The cold threshold was 30,000 ms and the warm threshold was 15,000 ms.
- Batched document discovery and parsing, concurrent front-matter owner reads, concurrent budget reads, and a local `.git` ref fast path were tested.
- The latest measured cold run was 44,728 ms; later clean reruns also remained above the cold threshold.
- The test was updated only to treat a missing trace file as zero Git operations, because the local ref fast path may issue no subprocesses.

## Where it rubs

- `R-082` in `tenet/specs/plan/alpha.0.md` requires the 500-document cold/warm timing behavior.
- The implementation work repeatedly crossed the stated timing threshold on this Windows environment.
- No specification or test change is proposed; the unresolved decision is whether the implementation needs further machine-specific optimization or an approved timing basis.

## Resolution

1. Stop: keep the performance work paused until the owner or environment owner decides the next basis.
2. Preserve the final cold/warm threshold and Git batching assertion; do not weaken the test.
3. Review the partial optimization changes and benchmark them on the target CI environment before selecting a final implementation.

### Follow-up: 2026-12-12 isolated profile

The branch was merged normally with `origin/main` and the failure was rechecked in a clean worktree. No `src/` check-path change existed between the escalated Flash tip and `origin/main`.

- Four isolated repetitions passed without changing the test or thresholds.
- The test itself reported `cold_ms=3813.9`, `warm_ms=3271.2`, with three Git operations.
- A Node CPU profile attributed the dominant synchronous process time to synthetic fixture setup through `test/helpers/tmpRepo.ts`; it did not identify a hot `src/` function in the check implementation.
- The earlier failure therefore remains environment- or contention-sensitive and is not reproducible at the profiled head.

Resolution: keep the 30,000 ms cold and 15,000 ms warm limits, and keep the exact Git-batching assertion. No `src/` change is justified by the current evidence. If CI crosses either limit again, retain this profile, capture the exact failing environment, and open a new escalation rather than loosening the contract.

## Completeness checklist

- [x] Names the stop signal and failing timing evaluations.
- [x] Names the lowest level that can resolve the environment-sensitive result.
- [x] Lists `stop` as the first option.
- [x] Isolated current-head timing is below both unchanged budgets.
- [ ] Confirms target-CI timing after the implementation is reviewed.
