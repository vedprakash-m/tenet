# CP-0046 sandbox observations

## Local evidence

The `test/verify/attest` suite covers canonical signing, tamper refusal, signed-store
immutability and retry, sealed-tree mutation, wrong run IDs, partial shards,
shared-head fork pull requests, exact and superseded candidates, and the
person-present wire contract. Ordinary Ed25519 keys report
`user_presence: "unavailable"` and do not accept the decision.

## Observed in tenet-sandbox on 0.3.0-rc.1 (2026-12-10)

The 0.3.0-rc.1 package was published to npm at 2026-12-10 01:28Z with the
`next` dist-tag. It reported integrity
`sha512-oKoLLf/zQacGo07tSWy0907z+v0tR8RDwW3BPdZ8D2xR4G9XtQgiR7QqFHfn9zBWll90wkD9cg5JZc/yOspxZw==`
and shasum `c21e3e5012558b04aaae962c9bca9ddb573108d7`. The GitHub
prerelease tarball reported sha256
`ec7ca257a1a460042acaadeb40a374240e34920d082957915c9dbab9854ff224`.

Sandbox PR #2, merged as `13c653e`, installed the rc at level `verify`; the
recorder installed Tenet from npm and the integrity matched the lock.

A signed receipt was stored at
`refs/tenet/evidence/sha256:eb66e5c4e473ec73b2036cf04a787ff64ffb06f0de731c808e448673dff29169/4745892dc1dad706-48451165336-1.json`.
The envelope used `ed25519` with key ID `sandbox-2026-12`.
`verifyReceipt` accepts it when the key is given as
`{public_key, key_id: "sandbox-2026-12"}`. Changing the conclusion, changing
`store_path`, using another key, or removing the envelope each make it invalid
with evidence state `"unsigned"`.

**Defect 1.** `init` writes `ci.test_workflow` as a file path. In rc.1 the
recorder compared it with the workflow name, so every bundle was refused with
`TN-RECORD-BUNDLE`. Sandbox PR #4, merged as `ca3f22e`, set the name as a
workaround; PR #3's card then showed "Tests 4 passed". The fix is PR #172.

**Defect 2.** Fixed on main by #173 (and #176 for the
`no-matching-change` crash), not yet seen in an installed package. In rc.1,
after the first write, the recorder kept no proof records or signed evidence
(`"wrote": false`) for runs `48451250586`, `48473649949`, and
`48473709024`. Runs `48473668066` and `48473664548` crashed with
`TN-INTERNAL`.

For the rc.1 package on 2026-12-10, the card hid the refusal reason and
showed only the code. Fix references are PR #172, PR #173 and PR #176; they
are fixed on main but not yet observed in an installed package.

The sandbox is a private repository on GitHub Free. Branch protection is
unavailable with HTTP 403, so the required-status observation remains open.

The end-to-end signed path is not yet complete. CI §10 failure outcomes in the
sandbox were not yet observed.

## RC.2 evidence (draft)

PR #178 tracks the 0.3.0-rc.2 sandbox evidence. Its tag source is PR #177,
which is awaiting CI and independent review. The rc.2 gate has not been
demonstrated: the draft keeps the CI §10 outcomes pending and does not replace
the rc.1 observations above.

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
