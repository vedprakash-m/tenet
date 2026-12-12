---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Escalation: CP-0062 case conflicts map to merged #153 proposed answers

> Work item: `CP-0062` · Stop signal: `change needs spec or test change` · Lowest level that can decide: `owner`

## What was attempted

- Built automatic baseline tightening in `src/verify/health-tighten.ts` using the proposed answers merged by PR #153 in `tenet/specs/tech-spec/health-followon-reduction.md` §6. Those answers still say **Needs Owner approval for CP-0062**. The build covers:
  - the decision `tightenHealthBaseline(committedFloor, currentOverlay, admitted)`,
  - chain selection `recoverHealthBaseline(committedFloor, anchor, signedSnapshots, verify)`,
  - the semantic `healthBasisDigest`, and the universal `canTighten` gates,
  - the overlay and snapshot schema `kit/schemas/health-overlay.json`, plus an optional per-entry `reset_seq` on the reviewed floor (`health-baseline.json`), and
  - the compare-and-swap writer through CP-0046 signing and evidence retention.
- Ran every independent case in `pkg/conformance/health-cp-0062/` through `test/health/cp-0062/conformance.test.ts`. The four case conflicts remain visible as `todo`; their expected results are not changed or weakened.

## Where it rubs

1. **Merged #153 now answers the case disagreements, but it still needs Owner approval.** The mapping is:

   | Case | Merged #153 §6 answer — Needs Owner approval |
   |---|---|
   | `n04-signed-orphan-recovery` | Q3 returns `unknown` with `TN-HEALTH-PROVENANCE` when a snapshot digest or signature cannot be verified, or when a snapshot does not connect to the anchor or a known signed predecessor; malformed predecessor formats still refuse, and `TN-HEALTH-RECOVERY-CONFLICT` is reserved for multiple verified children of one predecessor. |
   | `p05-semantic-basis-digest` | Q4 hashes only the exact `{limits, expiries}` projection; Q9 keeps run, attempt, epoch and predecessor fields out of the digest. |
   | `p10-ineligible-same-commit-retry` | Q6 and Q10 apply all tightening gates before retry metadata. An ineligible retry leaves the overlay unchanged and earns no evidence credit. |
   | `p11-invalid-predecessor` | Q7 refuses a non-null predecessor outside `^sha256:[0-9a-f]{64}$` with `TN-HEALTH-PROVENANCE` and reason `invalid-predecessor`. |

2. **The proposed diagnostic codes remain unapproved.** #153 §6 Q3 and Q5 propose `TN-HEALTH-RECOVERY-CONFLICT` and `TN-HEALTH-CAS-STALE`. `health.md` §6 says both registrations still need Owner approval under contracts §13. This PR therefore keeps their result `code` as `null` with reason tokens `recovery-conflict` and `cas-stale`; it does not add an unapproved diagnostic.
3. **CP-0046 is now on main.** The build uses its existing record, signing and evidence flow. `keepHealthBaseline` signs the complete canonical unsigned receipt, whose ID is `health-baseline-` plus the SHA-256 of its RFC 8785 body, whose digest includes the ID and `subject_digest`, and whose body includes `repository`. It keeps that receipt through `keepEvidence`, and only then activates `refs/tenet/records:health/baseline.json` by compare-and-swap. `record.ts` calls it only after the signed run record is kept. No new store is introduced.
4. **The gate strength is implemented but still proposed.** #153 §6 Q5 requires the protected default-branch tip, exact policy and subject, valid CP-0046 proof, complete eligible holding-or-improved evidence, no waiver and a compatible epoch on every write and retry. The recorder now fails closed unless the forge-reported branch equals the repository default branch and the run head equals the pinned policy base. An eligible run accepts any higher authorized floor epoch, including when the overlay missed consecutive reviewed-floor resets; Q2's one-step rule belongs to verification of consecutive reviewed floors. These rules remain **Needs Owner approval for CP-0062**.

Interpretations the cases need:

- The cases give allowances in shorthand. The adapter expands them into floor entries with one fixed tool identity, and simulates the writer's re-read-and-recompute loop for `p07`.
- A change-policy reset (`p03`, `p08`) is a reviewed floor at the new epoch. When the case gives no older epoch, the active overlay is one epoch older.
- A changed floor does not discard the overlay: each key's epoch decides whether the floor replaces that key, and siblings stay as they are.

## Resolution

1. Treat merged #153 §6 and its linked `health.md` §6 text as the provisional case-resolution source. Do not describe those proposed answers as approved.
2. Keep CP-0046's shipped signing/evidence path and `refs/tenet/records:health/baseline.json` CAS behavior. Do not add another store or an unsigned release path.
3. Keep the four case expectations and their `todo` markers unchanged until the Owner approves the proposed §6 rules. This records the conflict resolution without weakening or rewriting a test.
4. Keep `TN-HEALTH-RECOVERY-CONFLICT` and `TN-HEALTH-CAS-STALE` unregistered, with `code: null`, until the Owner approves and registers them under contracts §13.
5. Escalation status: the implementation and cases have a single provisional interpretation, but CP-0062 still **Needs Owner approval**. The Owner must approve #153 CP-0062 §6 and the two diagnostic registrations before merge.

## Completeness checklist

- [x] Maps each conflicting case to exact merged #153 §6 answers (`Q3`, `Q4`, `Q6`, `Q7`, `Q9`, `Q10`)
- [x] Names the remaining approval boundary and evidence (`health-followon-reduction.md` §6, `health.md` §6, conformance `todo` entries)
- [x] Preserves CP-0046 signing, evidence retention, records CAS, and the no-new-store boundary
- [x] Names the lowest level (`owner`) that can resolve it
- [x] Keeps all proposed and protected behavior marked Needs Owner approval
