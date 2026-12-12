# Release 0.3.0 (draft, waits for sandbox evidence)

This draft includes replay and trust, signed evidence with exact candidate binding, and red-team conformance for 0.3.0. It is not a published release; [L-0058](../../ledger/L-0058-ship-030-defer-second-identity.md) still requires the private signed path and the cross-platform Proving gates before the release is cut.

## Draft verification

- CP-0042's replay and trust checks cover safe failure when required evidence or controls are unavailable.
- CP-0046 binds signed evidence to the exact evaluation and candidate, rejects tampered or partial observations, and covers its 15 independent signed-evidence cases.
- CP-0022 ships four reference agent cards, two independent-definition skills, the careful-build criteria and `tenet agent check`; host execution and qualification beyond activation remain out of scope.
- The red-team draft suite has 37 rows: 29 declarations and 8 future cases with milestones.
- `test:red-team` validates fixture/catalog declarations and case status; it does not yet claim observed runtime outcomes.

## Pending real-sandbox observations

L-0058 D1 still requires the private `tenet-sandbox` signed path end to end. Per D2, the 0.3.1 gates are the CP-0019 live decision replay, a fork from a second identity, merge blocking under branch protection with `neutral` and `failure`, public Sigstore, and merge-queue observations. Evidence also remains pending for sealed network denial, public OIDC, hardware key presence and supersession behavior.
