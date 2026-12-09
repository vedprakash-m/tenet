# Release 0.3.0 (draft, waits for sandbox evidence)

This draft brings replay and trust into verification, adds signed evidence with exact candidate binding, and hardens failure handling. It is not a published release and is pending required observations from real sandboxes.

## Draft verification

- Replay and trust checks cover safe failure when required evidence or controls are unavailable.
- The release is still stacked for CP-0046 and CP-0021 settlement. Signed-evidence and red-team runtime guarantees are not claimed until those packet PRs land.
- The signed-evidence draft suite has 15 declared cases.
- The red-team draft suite has 37 rows: 29 declarations and 8 future cases with milestones.
- `test:red-team` validates fixture/catalog declarations and case status; it does not yet claim observed runtime outcomes.

## Pending real-sandbox observations

Real-sandbox evidence is still required for branch protection and required status behavior, a fork and second identity, sealed network denial, public Sigstore and OIDC, hardware key presence, and merge-queue and supersession behavior.
