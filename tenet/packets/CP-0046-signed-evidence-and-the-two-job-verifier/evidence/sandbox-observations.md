# CP-0046 sandbox observations

## Local evidence

The `test/verify/attest` suite covers canonical signing, tamper refusal, signed-store
immutability and retry, sealed-tree mutation, wrong run IDs, partial shards,
shared-head fork pull requests, exact and superseded candidates, and the
person-present wire contract. Ordinary Ed25519 keys report
`user_presence: "unavailable"` and do not accept the decision.

## Open: second-account fork event

1. Create a pull request in the test repository from a fork owned by a second
   GitHub account.
2. Run `Tenet tests` on the fork head and allow `Tenet recorder` to consume the
   completed run.
3. Record the workflow-run ID, fork repository, head SHA, downloaded artifact
   names, and final `Tenet` check run.
4. Confirm the check is published on the fork head and that the proof record and
   signed receipt bind that same head and run.

**Observation remains open:** this workspace has no second GitHub identity and
did not observe the event.

## Open: required status and superseded merge candidates

1. Enable a merge queue with `Tenet tests` required on an actual protected branch.
2. Queue two changes so the merge-group event identifies a candidate revision
   distinct from both pull-request heads.
3. Capture the candidate ID, candidate revision, target revision, member work,
   `Tenet` check run, candidate record, and signed receipt.
4. Supersede the first group with a replacement and confirm the first candidate
   record remains history with `status: "stale"` while only the replacement has
   authority.

**Observation remains open:** the required protection and queue need an eligible
forge plan and a live protected repository.

## Open: sealed runner containment

1. Run the generated `Tenet tests` workflow on a runner with outbound network
   denied after the locked package and toolchain are present.
2. Confirm no cache is reused, the runner image is recorded in the bundle, the
   check cannot read credentials, and a tracked-file write produces
   `TN-SEALED-DIRTY`.
3. Save sanitized job logs and the bundle checksum.

**Observation remains open:** local fixtures prove tracked-subject detection,
but this workspace did not have a network-isolated hosted runner.

## Open: hardware presence and public signing

1. Exercise `personPresentPayload` with an `sk-ssh-ed25519@openssh.com` key.
2. Compare one signature with a physical touch and one without; retain only the
   public wire bytes and sanitized signature metadata.
3. Exercise the configured public Sigstore/GitHub attestation backend and the
   verified OIDC fallback; retain the transparency-log reference or an explicit
   unavailable result.

**Observation remains open:** this workspace has no security key and no
credentialed public transparency-log test environment.
