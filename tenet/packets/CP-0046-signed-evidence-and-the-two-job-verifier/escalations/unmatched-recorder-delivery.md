---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {state: draft, digest: null, flags: []}
  where-it-rubs: {state: draft, digest: null, flags: []}
  resolution: {state: draft, digest: null, flags: []}
  completeness-checklist: {state: draft, digest: null, flags: []}
---
# Recorder delivery with no matching change

> CP-0046 · Stop signal: behavior absent from the contract · Lowest level: Owner

## What was attempted

Recorder run 48473664548 logged `TN-INTERNAL` with `no matching change` for a `workflow_run` delivery. The error comes from `record` when `recordAll` produces no evaluations. In the workflow-run path this happens when the delivery identifies one or more PRs and all their current heads differ from the tested run's head. The historical log does not retain the triggering run payload, so the source run and PR state at that instant are unverified.

## Where it rubs

[CI §3, `verify --record` step 1](../../../specs/tech-spec/ci.md#3-workflows) uses the PRs named by the workflow run and falls back to matching open PRs when the payload has none. It does not specify an outcome for a nonempty list when every named PR has since moved off the tested head. The same section's lifecycle observation covers a separate `pull_request_target: closed` delivery. [CI §10](../../../specs/tech-spec/ci.md#10-failure-modes) governs failed controls on an evaluated subject, and gives no output contract for this delivery without a subject.

## Resolution

1. Stop the unmatched-delivery change pending an Owner decision. The storage and shallow-history fixes can proceed independently.
2. Specify whether an authenticated stale delivery with no matching PR is a clean no-op or has a named observation. Define the CLI output and whether the observation belongs to the old tested SHA or to a PR stream.
3. Prove that a delayed delivery cannot publish to a newer PR head, and that a genuine default-branch push still records normally.

## Completeness checklist

- [x] Names the stopped behavior and the run that exposed it.
- [x] Cites the controlling sections and the gap.
- [x] Names the Owner as the lowest level that can resolve it.
- [x] Lists stop first.
