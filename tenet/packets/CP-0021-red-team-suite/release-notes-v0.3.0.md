# Release 0.3.0

Tenet 0.3.0 includes replay and trust, signed evidence with exact candidate binding, and the red-team declaration runner. [L-0058](../../ledger/L-0058-ship-030-defer-second-identity.md) requires the private signed path and the cross-platform Proving gates before publication.

## Verification

- CP-0042's replay and trust checks cover safe failure when required evidence or controls are unavailable.
- CP-0046 binds signed evidence to the exact evaluation and candidate, rejects tampered or partial observations, and covers its 15 independent signed-evidence cases.
- A required check stays failed when CI proof is unavailable. The live Owner override moves to 0.3.1. The first work is the [override contract](https://github.com/vedprakash-m/tenet/pull/200) and its [draft implementation](https://github.com/vedprakash-m/tenet/pull/204).
- CP-0022 ships four reference agent cards, two independent-definition skills, the careful-build criteria and `tenet agent check`; host execution and qualification beyond activation remain out of scope.
- The red-team draft suite has 37 rows: 29 declarations and 8 future cases with milestones.
- `test:red-team` validates fixture/catalog declarations and case status; it does not yet claim observed runtime outcomes.

## Sandbox evidence

The private signed-path replay produced all 18 expected outcomes, and its 54 retained receipts verified with the Owner's public key. [Sandbox replay #199](https://github.com/vedprakash-m/tenet/pull/199) · [Receipt verification #206](https://github.com/vedprakash-m/tenet/pull/206)

Under L-0058 D2, the 0.3.1 gates are the CP-0019 live decision replay, a fork from a second identity, merge blocking under branch protection with `neutral` and `failure`, public Sigstore, and merge-queue observations. Evidence remains pending for sealed network denial, public OIDC, hardware key presence and supersession behavior.

## Starter integrity

The starter at the tag source carries a provisional lock. Its registry integrity is pinned after publication from the Linux tarball produced by the `v0.3.0` release workflow. [L-0060](../../ledger/L-0060-owner-decisions-2026-12-12.md)
