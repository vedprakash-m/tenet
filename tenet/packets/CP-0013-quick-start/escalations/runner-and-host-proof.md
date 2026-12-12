---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["tenet/packets/CP-0013-quick-start/**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["tenet/packets/CP-0013-quick-start/**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["tenet/packets/CP-0013-quick-start/**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["tenet/packets/CP-0013-quick-start/**"], flags: []}
---
# Escalation: CP-0013 runner and qualifying-host proof is not available

> Work item: `CP-0013 / PR #190` · Stop signal: conflicting requirements · Lowest level that can decide: `owner`

## What was attempted

- Merged current `main` into `mai/cp-0013-groundwork`.
- Removed the tracked overnight report that was outside the CP-0013 Owns list.
- Completed the README first screen, starter payload, five quick-start pages, packed-candidate prover, four fixture repositories and three-platform workflow.
- Proved the packed candidate against all four fixtures and the shipped starter.
- Confirmed that `docs/quick-start` and the existing fixtures label every unimplemented stage as pending instead of a pass.
- Checked the dependency PRs: #194 (CP-0020) remains draft and conflicting; #189 (CP-0055) remains draft with open implementation blockers and failed verify jobs.

## Where it rubs

- The CP-0013 build contract in `tenet/specs/plan/0.1.0.md` lists `CP-0055` in *Needs* and requires executing a governed spec change, a careful change and the board.
- CP-0013 *Proving* requires both documented journeys on all three platforms and the shipped prompt with qualifying hosts.
- The current main branch has no completed CP-0020 work-command implementation or reference-runner implementation, and no qualifying-host evidence is available for this packet.
- Marking the `CP-0020`, `CP-0055`, blessing or qualifying-host stages as passing would weaken the proving requirement.
- PR #190 cannot be marked ready under the packet contract while its required runner and host evidence are absent.

## Resolution

1. Stop: keep PR #190 in draft and do not count pending runner or host stages as passes.
2. Continue CP-0013 implementation after #194 and #189 are merged and their real proving evidence is available.
3. Then run `npm run prove:quick-start -- --candidate <tgz>` with the runner-backed stages and qualifying hosts on Linux, macOS and Windows before marking PR #190 ready.

## Completeness checklist

- [x] Quotes the exact proving conflict and evidence.
- [x] Names the stop signal and checks against the dependency PRs.
- [x] Names the lowest level that can resolve the dependency.
- [x] Lists `stop` as the first option.
