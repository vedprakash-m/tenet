---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Escalation: PR #195 waits for the independent p04 correction

> Work item: `CP-0061` · Stop signal: external prerequisite remains open · Lowest level that can decide: `owner`

## What was attempted

- PR #195 head `33ebda344c9c940230a2ef82bdd20462474a5ff9` removes the p04-by-name mode rewrite, evaluates the published case unchanged, and derives the overlapping-distinct refusal from an in-memory `matrix-distinct` variant.
- The coupled decision and escalation records say that `matrix-agree` concatenates sampled runs and that the existing rule refuses overlapping distinct selectors.
- No file under `pkg/conformance/` changed in PR #195.
- An isolated synthetic worktree containing #195 plus Flash correction `0eaaec5b41c9691e95dd3485399655e8cc3a99be` passed the CP-0061 proof: 28 pass, 0 fail and 2 existing TODO cases. The published p04 ran unmodified in `matrix-agree`, and the synthesized distinct form refused `overlapping-selector`.
- The reviewer blocker on the former name-specific rewrite was answered at PR #195 comment `7658104563`.
- PR #195 is `MERGEABLE`, but exact-head `red-team` passed while `verify (ubuntu-latest)`, `verify (windows-latest)` and `verify (macos-latest)` failed because main still publishes p04 as `matrix-distinct`.

## Where it rubs

The independent p04 correction is published in PR #197 at `0eaaec5b41c9691e95dd3485399655e8cc3a99be`, but PR #197 remains open and its correction is not on `origin/main`. Until that prerequisite lands or is paired, #195 cannot run its exact head with the corrected published case, while CP-0061 requires agree-mode sample concatenation and retains the distinct-overlap refusal.

The repository rule says that until the CLI exists, the Owner moves packets by appending to `history` in `packet.yaml`. This agent therefore records the stop without self-moving CP-0061 from `parked` to `blocked`.

## Resolution

1. Stop: keep PR #195 blocked on the independent correction in #197; do not edit `pkg/conformance/`, weaken a test or change acceptance evidence.
2. Land #197 on main, then fetch and merge `origin/main` into `mai/cp-0061-p04`.
3. Run `npm test` on the merged exact commit, push it normally, and verify #195 is mergeable with all four exact-head checks green.
4. After the Owner confirms the packet move, record `blocked` through the required packet history mechanism if the block remains.

## Completeness checklist

- [x] Names the external prerequisite and exact failing check state.
- [x] Names the Owner as the lowest level that can decide the packet move and prerequisite landing.
- [x] Lists stop first and forbids editing the protected conformance case or weakening tests.
- [x] Records the isolated combined proof and the reviewer response.
