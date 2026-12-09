---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Escalation: CP-0062 writes and recovery need CP-0046; three cases disagree with the proposed answers

> Work item: `CP-0062` · Stop signal: `change needs spec or test change` · Lowest level that can decide: `owner`

## What was attempted

- Built the parts of automatic baseline tightening that need no signing, in `src/verify/health-tighten.ts`. The build uses the recommended answers in the unapproved decision brief, PR #153 (`tenet/specs/tech-spec/health-followon-decisions.md`, CP-0062 §§1–5). It covers:
  - the decision `tightenHealthBaseline(committedFloor, currentOverlay, admitted)`,
  - chain selection `recoverHealthBaseline(committedFloor, anchor, signedSnapshots, verify)`,
  - the semantic `healthBasisDigest`, and the universal `canTighten` gates,
  - the overlay and snapshot schema `kit/schemas/health-overlay.json`, plus an optional per-entry `reset_seq` on the reviewed floor (`health-baseline.json`).
- Ran every independent case in `pkg/conformance/health-cp-0062/` (PR #147, branch `flash/health-followon-cases` at `515d034`) through `test/health/cp-0062/conformance.test.ts`. Twelve cases pass. Three run as `todo`.

## Where it rubs

1. **CP-0046 is not built.** The build contract says: "Signed overlay recovery needs a compatible evidence signing and records binding, to be confirmed against CP-0046." Its Owner question asks to "Confirm CP-0046 as a hard dependency or define an approved release boundary for an unsigned subset". #153 CP-0062 §1 says "Require CP-0046 for writes and recovery." CP-0046 is `parked`. So this PR does **not** include:
   - the compare-and-swap writer to `refs/tenet/records:health/baseline.json`,
   - writing signed snapshots to `refs/tenet/evidence/…`,
   - signature, signer and approval checks. Recovery takes them as a `verify` callback that CP-0046 must supply.

   Nothing calls the reducer in production yet. To get the module into the build without a caller, `src/verify/health-tighten.ts` is added to the `build` entry list in `package.json`.
2. **Proposed diagnostic codes are not registered.** #153 §§3 and 5 propose `TN-HEALTH-RECOVERY-CONFLICT` and `TN-HEALTH-CAS-STALE`. No approved specification names them, so they are not added to `src/core/messages.ts` or `messages.md`. Where #153 would use them, the result carries `code: null` with reason tokens `recovery-conflict` and `stale-predecessor`.
3. **`n04-signed-orphan-recovery`.** The case expects `{"status": "unknown", "reason": "signed orphan recovery is undecided"}` for two snapshots whose predecessors are both unknown. #153 §3 says "Missing predecessor or invalid signature uses `TN-HEALTH-PROVENANCE`", and keeps `TN-HEALTH-RECOVERY-CONFLICT` for several verified children of one predecessor. The build refuses with `TN-HEALTH-PROVENANCE`, reason `missing-predecessor`. A separate test pins the multiple-children conflict.
4. **`p05-semantic-basis-digest`.** The case expects the literal `"basis_digest": "sha256:semantic"`, a placeholder no computed digest can equal. A separate test shows the digest depends only on limits and expiries: equal across epochs and run metadata, different for a changed limit or expiry.
5. **`p10-ineligible-same-commit-retry`.** The status (`holding`) and the kept baseline match. The case's reason, "same-commit retry is ineligible", names a retry. #153 §5 applies the same gates to every write, so the build gives one reason for any ineligible observation.
6. **Open questions #153 does not answer.** `QUESTIONS.md` item 6, on whether an eligible reset exception can change an ineligible same-commit retry, is answered only by §5's "every write and retry". Item 7, on what separates an invalid predecessor from a valid older tip, is decided here as follows: a predecessor that is not 64 lowercase hex characters is `predecessor invalid` (`TN-HEALTH-PROVENANCE`), and a well-formed one that is not the active snapshot is `stale-predecessor` (re-read and recompute).

Interpretations the cases needed (no conflict, but not stated anywhere):

- The cases give allowances in shorthand. The adapter expands them into floor entries with one fixed tool identity, and simulates the writer's re-read-and-recompute loop for `p07`.
- A change-policy reset (`p03`, `p08`) is a reviewed floor at the new epoch. When the case gives no older epoch, the active overlay is one epoch older.
- A changed floor does not discard the overlay: each key's epoch decides whether the floor replaces that key, and siblings stay as they are.

## Update after #147 landed on main (2026-12-09)

- **The cases changed after the snapshot.** #147's commit `f2f11ec` changed the expected results:
  - `p05-semantic-basis-digest` now expects `unknown` (`depends_on: CP-0062 Q7`).
  - `p10-ineligible-same-commit-retry` now expects `unknown` (`depends_on: CP-0062 Q6`).
  - `p11-invalid-predecessor` now expects `unknown` (`depends_on: CP-0062 Q7`).
- `p11` is a new conflict. The build refuses a malformed predecessor with `TN-HEALTH-PROVENANCE`, a choice #153 does not cover.
- All three now run as `todo`, with the case unchanged.
- **CP-0046 is on main.** Item 1 above is superseded: the writer is built on its record flow (`keepHealthBaseline`, called after `keepRecord` in `src/verify/record.ts`).

## Resolution

1. Stop: keep CP-0062 unmerged on these points until decided.
2. Approve #153 CP-0062 §§1–5, build CP-0046, then add the writer and signature checks on top of this reducer. Register the two codes in contracts §13, and update `n04`, `p05` and `p10` to the #153 behavior.
3. Approve an unsigned release boundary: ship this reducer with an unsigned writer, behind the Owner's decision, and keep recovery disabled until CP-0046.

## Completeness checklist

- [x] Quotes exact conflicting specification lines with their IDs (`R-175`, plan CP-0062 *Needs* and *Edge cases*, #153 CP-0062 §§1, 3, 5)
- [x] Names the stop signal and evidence (`test/health/cp-0062/conformance.test.ts` todo entries; CP-0046 `parked`)
- [x] Names the lowest level (`owner`) that can resolve it
- [x] Lists `stop` as the first option
