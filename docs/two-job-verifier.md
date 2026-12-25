# The two-job verifier

Since 0.3.0, Tenet uses two separate jobs at `verify`: a sealed test job and an attest job. This keeps test execution away from the identity that signs and records evidence.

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

- a bundle from a different workflow run;
- a changed or tampered report;
- retries and reruns;

If a pull request or merge candidate moves to a new revision, the evidence must be re-established for that revision.

Fork pull requests are matched by head SHA like any other pull request; pull requests sharing a head get one combined check. Fixed merge candidates are also bound by candidate ID, candidate ref and member work. The recorder accepts merge-queue test runs and keeps candidate-only proof; it has not been tried on a live GitHub merge queue. Live fork observations and the separate merge-queue observation feature (CP-0035) remain parked.

For a fixed merge candidate, the recorder marks it stale when the checked-out candidate is stale, the candidate ref no longer resolves to the tested commit, or a member pull request's head is not an ancestor of the tested candidate. A changed member head that is still an ancestor does not make the candidate stale. It does not use the same stale-card path for an ordinary pull request: an ordinary delivery is matched to pull requests that still have the workflow run's head, and a run with no remaining match can stop with no matching change and publish no proof card or receipt.

## Merge admission

At `verify`, merge admission requires the `health-ratchet` rule to be enforced and an approved integration anchor (the starting commit for merge records). A gap caused by missing signed merge records and lasting more than 24 hours holds new express and quick pull requests in the affected areas when they were opened after the boundary; it does not hold work opened on or before it. Careful and deep work cannot bypass the hold by relabelling: it needs an approved definition and criteria when changing from quick or express. The recorder reports the hold; repository branch protection still decides whether a failed check stops a merge.

## Failure remains visible

The installed recorder detects missing signing material and evidence, proof, or candidate record-write failures it can observe. Missing signing material produces no signed receipt and an `unsigned` result with `failure` at `verify` or `assure`. Signing happens before evidence storage: a storage failure means the recorder could not confirm the receipt was kept, not necessarily that no receipt exists. The recorder then sets the proof card to `results not kept` and tries to publish a failing or degraded check after the record-writing steps.

The CI §10 rule and `requiredOutcome` helper also describe unavailable controls and the `accepted-without-verification` label for a valid override. The installed `verify --record` path does not call `requiredOutcome` or pass override data. It does not turn an override input into that label by itself.

The boundary does not make self-testing infallible. Independent tests, distinguishing evidence, review and external holdout cover that honest limit.

At `assure`, the App pinned by the protected policy must report the external holdout check on the exact tested
commit. When a pull-request workflow tests GitHub's temporary merge commit, the App must report on that commit
for the recorder to give credit. The receipt records the Owner's declaration of isolation.

## Override and unavailable outcomes

An unavailable required control is a different recorded result from a valid override. At `verify` or `assure`, an unavailable required control remains `failure`; it is not changed to `neutral` and is not silently treated as passing. A valid override is an accepted waiver recorded as `accepted-without-verification`, with no verified credit. It does not replace the missing control's evidence or make the unavailable control less visible.

The live override contract and recorder wiring are not built yet and are separate from this outcome rule. Until that wiring exists, the shipped `verify --record` path must not infer or publish an override from unbound input.

## Sigstore unavailable outcome

Public Sigstore/GitHub attestations are a parked path, not an automatic signing fallback in the shipped 0.3.0 recorder. A Sigstore probe distinguishes three outcomes:

- `signed` means the exact receipt has verified attestations and replay remains consistent;
- `unsigned` means the verifier returned the explicit no-attestations result for the exact receipt being tested;
- `unavailable` means the verifier could not run or verify, including launch failure, non-zero operational errors such as HTTP 403, network or authentication failure, invalid output, replay mismatch or process termination.

An unavailable Sigstore verifier records `unavailable` with the exact command error and stops the gate. It does not write tamper evidence or become a successful unsigned result. HTTP and other operational failures must not be relabelled as an attested absence.

## Related pages

- [Signed evidence](signed-evidence.md)
- [CI and verification](../tenet/specs/tech-spec/ci.md)
- [Trust observations](../tenet/specs/tech-spec/evidence.md)
