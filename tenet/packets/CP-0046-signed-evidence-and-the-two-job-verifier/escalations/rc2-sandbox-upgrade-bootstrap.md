---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# The old sandbox pin blocks the rc.2 upgrade PR

> Work item `CP-0046` · Stop signal: the upgrade depends on replacing the failed verifier · Lowest level that can decide: Owner

## What was attempted

- Published rc.2 to npm `next` from the reviewed tag. [Sandbox #21](https://github.com/vedprakash-m/tenet-sandbox/pull/21) pins the exact Linux publish artifact. The [producer](https://github.com/vedprakash-m/tenet-sandbox/actions/runs/48738741660) passed. The [Tenet check](https://github.com/vedprakash-m/tenet-sandbox/runs/149825805683) failed. It reports both `signed evidence results not kept` and `results not kept`.

## Where it rubs

- The release instruction permits the sandbox upgrade merge when green. The recorder resolves the target base lock for the upgrade PR, so #21 is evaluated by rc.1, whose ref persistence defect was fixed in rc.2. The card also identifies changes to protected version-pinned files.
- During the live timeout, the current authenticated GitHub identity began receiving repository-level 404 responses for the sandbox from the PR and Actions APIs. Git also returned “Repository not found.” At the last accessible query, the 30-minute contracted check was still running. The locally fetched evidence and record refs are available for the earlier fixtures.

## Resolution

Ved authorized one bootstrap merge on 2026-12-11, as relayed by the Captain. The exception applies to sandbox #21 once it pins the published rc.3 artifact, despite the known [failed rc.1 check](https://github.com/vedprakash-m/tenet-sandbox/runs/149825805683). The normal merge requirement applies after the bootstrap.

1. Leave #21 open until the Owner decides how to bootstrap the new default-branch recorder.
2. Recommend collecting explicitly isolated proofs with #21's registry-pinned head as the base while the default branch stays on rc.1. Keep the fixture PRs open and record which base and recorder version each run used.
3. If the Owner requires the sandbox upgrade on the default branch, ask them to explicitly authorize that one merge with its known rc.1 failure, or supply a green upgrade path using the existing policy and registry.
4. Sandbox access returned when the authorized login was active again. The [timeout recorder](https://github.com/vedprakash-m/tenet-sandbox/actions/runs/48743480771) reported failure with `wrote: true` and kept a receipt.

Resolved on 2026-12-11. Under Ved's one-time authorization, relayed by the Captain, [sandbox #21](https://github.com/vedprakash-m/tenet-sandbox/pull/21) merged directly to rc.3 at `f58f6cee1aabe08e54d1f2b529b2daf8f621c18a`. The [rc.3 producer passed](https://github.com/vedprakash-m/tenet-sandbox/actions/runs/48947359404). The [rc.1 recorder check failed](https://github.com/vedprakash-m/tenet-sandbox/runs/150546282952) with the known loss of kept results. The exception was used once.

## Completeness checklist

- [x] Names the exact PR, runs and failing check.
- [x] Names the Owner as the decision maker.
- [x] Lists holding the upgrade merge first.
