# Release 0.3.0 (draft, waits for sandbox evidence)

This draft targets replay and trust, signed evidence with exact candidate binding, and red-team conformance for 0.3.0. It is not a published release, and it does not claim the pending CP-0042 or CP-0046 code as shipped before their packet pull requests are in the release base.

## Draft verification

- CP-0042's replay and trust checks are a pending 0.3.0 target until its packet pull request settles in the release base.
- The release is still stacked on CP-0021 settlement and does not claim signed-evidence or red-team runtime guarantees.
- CP-0046's signed-evidence draft suite has 15 declared cases; that packet remains a pending target until #143 lands.
- The red-team draft suite has 37 rows: 29 declarations and 8 future cases with milestones.
- `test:red-team` validates fixture/catalog declarations and case status; it does not yet claim observed runtime outcomes.

## Pending real-sandbox observations

Real-sandbox evidence is still required for branch protection and required status behavior, a fork and second identity, sealed network denial, public Sigstore and OIDC, hardware key presence, and merge-queue and supersession behavior.
