---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["tenet/packets/CP-0024-release-0-1-0/**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["tenet/packets/CP-0024-release-0-1-0/**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["tenet/packets/CP-0024-release-0-1-0/**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["tenet/packets/CP-0024-release-0-1-0/**"], flags: []}
---
# Escalation: CP-0024 waits for the real runner and completed quick start

> Work item: `CP-0024 / PR #193` · Stop signal: conflicting requirements · Lowest level that can decide: `owner`

## What was attempted

- Merged current `main` without rebasing.
- Fixed the fake runner package so its executable is included in the packed artifact.
- Moved three-platform proof of the actual core and fake runner pair into a separate `release-groundwork` workflow.
- Restored `.github/workflows/release.yml` to `main`; its tag trigger and real publication path are unchanged.
- Passed the seven release-groundwork tests.
- Packed the core and fake runner once and proved the pair, package licences, exact dependency, and 45 stable schema IDs.
- Exercised partial-publication and wrong-digest reconciliation without publishing anything.
- Checked the prerelease dependency PRs: CP-0013 remains draft and escalated, while CP-0055 remains draft with open blockers.

## Where it rubs

- The CP-0024 build contract lists CP-0013 in *Needs* and requires the runner-backed quick-start proving command.
- CP-0024 must prove the real `@vedprakash-m/tenet-runner` package from CP-0055, not the fake runner retained only for groundwork tests.
- The full proving contract requires real sandbox careful-lane evidence.
- Registry digest verification, starter promotion, schema-site resolution after publication, the release decision and release record cannot be completed without an authorized publication candidate.
- The current standing instruction forbids publishing, signing, and handling npm credentials, so those final steps cannot be simulated as passes.

## Resolution

1. Stop: keep PR #193 in draft and do not modify the real tag workflow or count fake-runner proof as real release proof.
2. Merge or otherwise complete CP-0055 and CP-0013 after they pass their proving contracts.
3. Replace the fake runner in the pair workflow with the completed real runner package and run the careful-lane sandbox proof.
4. Use an authorized release run for registry digest, starter pin and schema-site verification; retain pending announcement evidence separately.

## Completeness checklist

- [x] Quotes the exact proving and publication constraints.
- [x] Names the stop signal and dependency evidence.
- [x] Names the lowest level that can authorize the remaining publication work.
- [x] Lists `stop` as the first option.
