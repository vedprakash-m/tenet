# Release 0.3.0 (draft, waits for sandbox evidence)

This draft includes replay and trust and targets signed evidence with exact candidate binding and red-team conformance for 0.3.0. It is not a published release, and it does not claim CP-0046 as shipped before #143 is in the release base.

## Draft verification

- CP-0042's replay and trust checks cover safe failure when required evidence or controls are unavailable.
- The release is still stacked on CP-0021 settlement and does not claim signed-evidence or red-team runtime guarantees.
- CP-0046's signed-evidence draft suite has 15 declared cases; that packet remains a pending target until #143 lands.
- The red-team draft suite has 37 rows: 29 declarations and 8 future cases with milestones.
- `test:red-team` validates fixture/catalog declarations and case status; it does not yet claim observed runtime outcomes.

## Pending real-sandbox observations

Per [L-0058](../../ledger/L-0058-ship-030-defer-second-identity.md) D2, the 0.3.1 gates are the CP-0019 live decision replay, a fork from a second identity, merge blocking under branch protection with `neutral` and `failure`, public Sigstore, and merge-queue observations. Real-sandbox evidence also remains pending for sealed network denial, public OIDC, hardware key presence and supersession behavior.
