# The two-job verifier

Tenet 0.3.0 uses two separate jobs at `verify`: a sealed test job and an attest job. The separation keeps test execution away from the identity that signs and records evidence.

## Test job

The test job runs the change's checks. It:

- has no write token;
- is read-only;
- has network denied;
- does not use a shared cache;
- uses allowlisted variables;
- records the runner image;
- checks whether the subject changed while checks ran.

After the checks finish, the test job writes a bundle containing the run identity, tested commit, candidate, check outcomes, report digests and report files. It uploads the bundle as a workflow artifact.

The change under test does not have the protected signer or write access to the evidence store.

## Attest job

The attest job is the recorder at `verify`. It does not execute the pull-request code. It:

- has no cache;
- recomputes the tested subject;
- accepts bundles only from the named test workflow and the matching head SHA;
- validates provenance, completeness and bundle size;
- evaluates protected paths and replay events;
- signs evidence and observations;
- posts the status check and decision records;
- writes signed evidence to the evidence store.

The attest job uses the protected workflow identity when signing. It also keeps run, attempt and candidate identity visible, so a retry is distinguishable from a new evaluation.

## Candidate binding

A candidate is fixed to a subject digest and a head SHA. The attest job applies the result only to that candidate.

This gives the verifier fixed-candidate behavior for:

- a stale head;
- a bundle from a different workflow run;
- a changed or tampered report;
- missing or partial matrix shards;
- retries and reruns;
- fork pull requests;
- missing or invalid signing identities.

If a pull request or merge candidate moves to a new revision, the evidence must be re-established for that revision.

## Failure remains visible

The two-job boundary keeps failed evidence observable. Missing evidence, an unavailable signing key, a wrong run and store loss are reported in the result. They are not converted into a passing or neutral result.

The boundary does not make self-testing infallible. Independent tests, distinguishing evidence, review and external holdout cover that honest limit.

## Related pages

- [Signed evidence](signed-evidence.md)
- [CI and verification](../tenet/specs/tech-spec/ci.md)
- [Trust observations](../tenet/specs/tech-spec/evidence.md)
