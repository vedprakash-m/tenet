# The two-job verifier

Tenet 0.3.0 plans two separate jobs at `verify`: a sealed test job and an attest job. The separation keeps test execution away from the identity that signs and records evidence.

## Test job

The stock test workflow requests read-only GitHub token permissions and sets `TENET_SEALED=1`. In sealed mode, Tenet compares the tracked subject before and after setup and check commands. If those commands change the tracked subject, the result is inconclusive.

The current template does not itself provide every required host isolation control:

- the GitHub Actions checkout remains writable;
- the child process inherits the workflow environment;
- the template does not deny network access;
- the runner image field is recorded only when `ImageOS` is available.

Read-only filesystem access, network denial and environment allowlisting are required host controls described in CI §5. They should be provided by the host rather than presented as guarantees of the stock template.

After the checks finish, the test job writes a bundle containing the run identity, tested commit, candidate, check outcomes, report digests and report files. It uploads the bundle as a workflow artifact.

The change under test does not have the protected signer or write access to the evidence store.

## Attest job

The attest job is the recorder at `verify`. It checks out the default branch, uses the target lock and invokes `verify --record`; it does not execute the pull-request code. It:

- has no cache;
- recomputes the tested subject;
- accepts bundles only from the named test workflow and the matching head SHA;
- validates provenance, completeness and bundle size;
- evaluates protected paths and replay events;
- signs the evaluation receipt;
- posts the status check and decision records;
- writes signed evidence to the evidence store.

The attest job signs the evaluation receipt at `verify` or `assure` when a usable key is present. It keeps the evidence separate and publishes the status check. Lifecycle and decision-capture deliveries use separate CLI handlers. It also keeps run, attempt and candidate identity visible, so a retry is distinguishable from a new evaluation.

## Artifact completeness

The recorder compares downloaded artifacts with the artifacts listed by GitHub. It can reject a listed artifact that is unavailable or a bundle whose shard is invalid.

The recorder has no expected matrix inventory. It cannot detect when a matrix job uploads no artifact while other matrix artifacts survive. For that reason, missing or partial matrix coverage should be described with this limitation rather than as complete shard detection.

## Candidate binding

A candidate is fixed to a subject digest and a head SHA. The attest job applies the result only to that candidate.

This gives the verifier fixed-candidate behavior for:

- a stale head;
- a bundle from a different workflow run;
- a changed or tampered report;
- retries and reruns;

If a pull request or merge candidate moves to a new revision, the evidence must be re-established for that revision.

Fork pull requests sharing a head and fixed merge candidates use separate candidate binding in the recorder code. These behaviors are implemented in main, but their live fork and merge-queue observations remain deferred to 0.3.1.

## Failure remains visible

The two-job boundary keeps failed evidence observable. At `verify` and `assure`, an unavailable required control yields `failure`, and an allowed override is recorded as `accepted-without-verification`. The same degraded evidence can yield `neutral` below those levels.

Missing or unusable signing material is reported on the proof card and check as `unsigned` with `failure`. There is no signed receipt in that case. An evidence-store write failure can also leave no stored receipt.

The boundary does not make self-testing infallible. Independent tests, distinguishing evidence, review and external holdout cover that honest limit.

## Related pages

- [Signed evidence](signed-evidence.md)
- [CI and verification](../tenet/specs/tech-spec/ci.md)
- [Trust observations](../tenet/specs/tech-spec/evidence.md)
