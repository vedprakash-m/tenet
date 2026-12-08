---
id: L-0056
kind: decision
date: 2026-12-08
packet: CP-0021
title: "Alpha.2 decisions: independent red-team cases, no new recorder permissions yet, stricter freshness, and a public sandbox"
---
# L-0056 · Alpha.2 Owner decisions

## Context

The overnight build of 2026-12-07 to 12-08 raised four questions only the Owner can settle:

- CP-0021's contract gave its builder `pkg/conformance/red-team/`. The red-team cases attack code the same builder wrote in CP-0042 and CP-0046, and builders don't edit `pkg/conformance/**`. The builder stopped and escalated (`packets/CP-0021-red-team-suite/escalations/prohibited-implementation-path.md`).
- CP-0046 added `id-token: write` and `attestations: write` to the recorder workflow in `kit/workflows/tenet.yml`, which every adopting project receives. ci §3, a protected section, does not grant them. ci §5 names Sigstore or GitHub attestations as the default for public repositories, and they need both. No CLI code uses them yet.
- In CP-0042 (#141), a trust observation with `stale: false` and no `observed_at` yields `enforced*`, as independent case `replay-trust/p05` expects. Nothing then shows the observation is under 7 days old, which evidence.md §4 requires.
- `tenet-sandbox` is private on GitHub Free, where branch protection isn't available, so the 0.2.1 replay runbook (#138) and CP-0021's check of CI §10 under actual branch protection can't run there.

## Decision

The Owner decides:

1. **D1 · Independent red-team cases.** An independent author who did not build CP-0042 or CP-0046 writes the fixtures and expectations under `pkg/conformance/red-team/`. CP-0021's builder owns the runner, the `test:red-team` script and the CI job. [plan/alpha.2.md](../specs/plan/alpha.2.md) CP-0021 *Owns* changes to match.
2. **D2 · No new recorder permissions yet.** CP-0046 removes `id-token` and `attestations` from the recorder workflow and its tests. They return through a change to ci §3, which the Owner approves, once the Sigstore path has been observed in a public sandbox. That change also resolves the gap between ci §3 and ci §5.
3. **D3 · Freshness needs a time.** `enforced*` requires an `observed_at` and an evaluation instant. Without them, the result is never `enforced*`. An independent author amends `replay-trust/p05` and adds a case for the missing time, and CP-0046 carries the code change with its own Proving step.
4. **D4 · Two sandboxes.** The Owner creates a second, public sandbox holding synthetic content only, for branch protection, CI §10 and the Sigstore path. The private `tenet-sandbox` stays as the test bed for Ed25519 signing. The replay runbook (#138) names which steps run in which sandbox.

## Evidence

The Owner chose each option on 2026-12-08, after the overnight reviews of #141, #138 and the CP-0021 and CP-0046 branches. Creating the public sandbox and the second GitHub identity remain the Owner's actions.
