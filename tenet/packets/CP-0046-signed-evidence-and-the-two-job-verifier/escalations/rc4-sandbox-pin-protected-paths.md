---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved-mishra}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# The rc.4 sandbox pin touches protected files

> Work item `CP-0046` · Stop signal: the pin retains an expected failed check on the protected upgrade · Lowest level that can decide: Owner

**Resolved.** The Owner granted a one-time sandbox-only exception for [#57](https://github.com/vedprakash-m/tenet-sandbox/pull/57). The Captain merged it as `3a0df967312323ab182fec765b1d5d743fde1656`. The failed Tenet check remains recorded. Normal merge rules apply to every other sandbox PR.

## What was attempted

- [The rc.4 release workflow](https://github.com/vedprakash-m/tenet/actions/runs/49049885856) published `0.3.0-rc.4` to npm `next` at `f87eaf1fa0624d41fa62721165127b0a0be71f93`. The Linux tarball matches its release checksum. [Sandbox #57](https://github.com/vedprakash-m/tenet-sandbox/pull/57) and both isolated fixture bases pin its SHA-512.
- The [pin PR's producer](https://github.com/vedprakash-m/tenet-sandbox/actions/runs/49051177488) passed. After adding the sandbox's existing acceptance items, the [recorder rerun](https://github.com/vedprakash-m/tenet-sandbox/actions/runs/49051290733) kept a failure record. The [Tenet check](https://github.com/vedprakash-m/tenet-sandbox/runs/150880541234) shows the protected workflows and lock changed. It also reports no new tagged tests in this pin-only change.
- The replay dry run validated all eighteen source heads on the candidate pin and both isolated bases. It created no remote fixture branches. Sandbox `main` still pins rc.3.

## Where it rubs

- [CI §10](../../../specs/tech-spec/ci.md#10-outcomes) limits the first-install protected-path exemption to the absence of target policy. The sandbox already has a verify-level target policy protecting `tenet.lock` and both workflows.
- The [earlier bootstrap decision](rc2-sandbox-upgrade-bootstrap.md) covered sandbox #21 only. Path B defers live override. This PR's check continues to report its actual result.

## Resolution

1. Pause the default-base replay until the approved rc.4 pin is on sandbox `main`.
2. Recommend that the Owner authorize the Captain to merge this sandbox-only version pin with its protected-path check recorded as failure. The branch API reports `protected: false`. Keep the policy, tests, check conclusion and signing setup in place. Once merged, run all eighteen fixtures together against the published pin.
3. If the Owner prefers keeping the default branch on rc.3, ask them to approve the equivalent version-pinned ordinary PR fixtures against the separate upgrade base and record that difference from the default-base plan.

## Completeness checklist

- [x] Names the governing spec and prior limited authorization.
- [x] Links the publication, upgrade, producer, recorder and failed check.
- [x] Identifies the Owner decision and recommends a scoped resolution.
- [x] Lists holding the affected proof first.
