---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Escalation: red-team fixtures declare outcomes but do not observe them

> Work item: `CP-0021` · Stop signal: `open contract decision` · Lowest level that can decide: `owner`

## What was attempted

- Built the runner, `test:red-team` script and CI job without editing independent files below `pkg/conformance/**`.
- The runner validates fixture and catalog identities, guarantee ceilings and future milestones, and reports the independent expected projection.
- Independent reviewers found that this validates declarations but does not execute Tenet behavior. A changed implementation could still leave a declared `result: "pass"` unchanged.

## Where it rubs

- CP-0021 owns comparison of observed outcomes and guarantee levels.
- The supplied fixtures are descriptive JSON and do not contain runnable commands, report bytes or an SDK operation for an observed result.
- L-0056 D1 assigns fixture authorship to an independent author and does not authorize the CP-0021 builder to make them executable.
- Reporting the expected value as `pass` would claim observation that the runner did not make.

## Resolution

1. Stop: do not label descriptive declarations as observed passes or claim the red-team build gate.
2. Owner decision: choose one contract-complete path:
   - have the independent author add runnable inputs so the runner drives the CLI/SDK;
   - define a `declared` or `not-observed` result and update the alpha.2 gate wording;
   - explicitly link existing executable suites for cases that can reuse them.
3. Keep the runner's structural validation and CI wiring. It must fail or mark unknown when an applicable case has no executable observation.

## Completeness checklist

- [x] Names the open contract decision and the affected CP-0021 behavior
- [x] Names independent fixture ownership under L-0056 D1
- [x] Names `owner` as the lowest level that can resolve it
- [x] Lists stop as the first resolution
