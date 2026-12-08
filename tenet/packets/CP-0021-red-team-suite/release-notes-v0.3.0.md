# Release 0.3.0 (draft, waits for sandbox evidence)

This draft brings replay and trust into verification, adds signed evidence with exact candidate binding, and hardens failure handling. It is not a published release and is pending required observations from real sandboxes.

## Verified

- Replay and trust checks cover safe failure when required evidence or controls are unavailable.
- Signed evidence binds records to exact evaluation candidates and rejects mismatches.
- The signed-evidence suite has 15 cases.
- The red-team suite has 37 rows: 29 pass now and 8 are future cases with milestones.
- `test:red-team` checks the red-team catalog and case status.

## Pending real-sandbox observations

Real-sandbox evidence is still required for branch protection and required status behavior, a fork and second identity, sealed network denial, public Sigstore and OIDC, hardware key presence, and merge-queue and supersession behavior.
