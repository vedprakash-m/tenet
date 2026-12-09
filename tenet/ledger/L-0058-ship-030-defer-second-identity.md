---
id: L-0058
kind: decision
date: 2026-12-08
packet: CP-0046
title: "0.3.0 ships with signing observed in the private sandbox; observations that need a second identity move to 0.3.1"
---
# L-0058 · 0.3.0 ships before the second-identity observations

## Context

The alpha.2 build gate in [plan.md §1](../specs/plan.md#1-milestones) reads: red-team cases pass at their levels, and the sandbox repository runs the signed path end to end, including CI §10's `failure` outcomes. [L-0055](L-0055-parallel-build-after-0.2.0.md) D1 also made the CP-0019 live replay a gate of the alpha.2 release, and [L-0056](L-0056-alpha2-owner-decisions.md) D4 put branch protection, the fork pull request and the Sigstore path in a second, public sandbox.

On 2026-12-08 the alpha.2 code was complete: CP-0042 merged, and CP-0046 (#143) and CP-0021 (#160) were in review. Several observations still need a second GitHub identity and a public sandbox, neither of which exists yet: the CP-0019 decision replay (an approval must come from someone other than the author), the fork pull request from a second account (CP-0040 Spike B), merge blocking under real branch protection, and Sigstore signing. [L-0053](L-0053-defer-cp0019-sandbox-replay.md) set the precedent of shipping with an observation deferred to a named point release.

## Decision

The Owner decides:

1. **D1 · 0.3.0 ships when** CP-0042, CP-0046 and CP-0021 are merged with their Proving steps passing on all three platforms, the red-team suite passes at its declared levels, and the private `tenet-sandbox` runs the Ed25519 signed path end to end: a test run, the recorder signing the evidence, the record kept, and a verify-level `failure` conclusion when a required control is unavailable (ci §10).
2. **D2 · Moved to 0.3.1,** each a required gate there: the CP-0019 live decision replay, the fork pull request from a second identity, merge blocking under branch protection with `neutral` and `failure` (DEC-53), the Sigstore path and the merge-queue observations. CP-0019 stays open until its replay passes.
3. **D3 · 0.2.1 is not released separately.** Its only gate was the CP-0019 replay, which now gates 0.3.1. The 0.2.1 release draft (#140) closes unmerged.
4. **D4 · Honest notes.** The 0.3.0 release notes and README list every observation in D2 as pending, with no claim that it was observed.

## Evidence

The Owner chose this on 2026-12-08, when asked how 0.3.0 could ship the same day, with the alternative of keeping the full gate until the second identity and public sandbox exist.
