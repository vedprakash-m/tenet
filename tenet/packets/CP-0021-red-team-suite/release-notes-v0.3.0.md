# Tenet 0.3.0 (draft)

This release adds signed evidence and a two-job verifier. It is not a published release until the sandbox gate and real-sandbox evidence are complete.

## What ships

- **Signed evidence:** evaluation receipts bind the subject, repository, work, evaluation, proof card and conclusion. The signing envelope carries the algorithm, key ID, signature and evidence-store path.
- **Two-job verification:** the test job creates a bundle, and the recorder job validates, signs and publishes the result.
- **Red-team coverage:** `test:red-team` checks that adversarial fixture inputs and expected results bind to the same catalog cases, declared levels and delivery milestones. It validates catalog and declaration consistency; it does not execute adversarial cases against a live host.
- **Recorder fixes:**
  - #172 fixes the test-workflow name/file mismatch that refused bundles.
  - #173 fixes proof and evidence writes for blob-filtered checkouts and shallow-runner merge-base cases.
  - #176 makes a stale ordinary PR delivery return `TN-RECORD-STALE-DELIVERY` instead of crashing.
- **Health answers:** CP-0039 Owner answers settle the scope cut, health-regression waiver strength and expiry, source maps for information-only dogfooding, and `.gitattributes` protection. The health conformance answers also cover SARIF admission, report limits, architecture-module provenance, stale waivers and proof-card rendering.

## Upgrade from 0.2.0

Install 0.3.0 and run the repository upgrade:

~~~sh
npm install --global @vedprakash-m/tenet@0.3.0
tenet upgrade
tenet doctor
~~~

Review and commit the regenerated lock and workflow files. At a repository that uses signed evidence, configure:

- repository variable `TENET_SIGNING_BACKEND=ed25519`;
- protected secret `TENET_SIGNING_KEY` containing an Ed25519 private PEM;
- optional repository variable `TENET_SIGNING_KEY_ID` for an explicit receipt key ID.

Keep private keys out of Git, `tenet.yaml`, logs and pull-request text.

To adopt `verify`, run `tenet level verify`. If promotion requires an approved `change-policy` decision, record that decision and rerun the level command.

Before opening a pull request, run `tenet verify --local` and confirm that the test workflow, signing variables and evidence-store permissions are ready.

## Diagnostics

- `TN-RECORD-BUNDLE`: the recorder refused a workflow bundle.
- `TN-RECORD-STALE-DELIVERY`: every listed pull request moved away from the workflow run head.
- `TN-RECORD-TIP`: the board read saw records-ref tip drift.
- `TN-SEALED-DIRTY`: the sealed test job changed a tracked file.
- `unsigned` with `failure`: signing material is missing or unusable at `verify` or `assure`.
- `results not kept`: the recorder could not confirm proof, candidate or evidence writes.

Use the project troubleshooting and recorder diagnostics for these fixes.

## Sandbox gate evidence — placeholder

**Status:** pending. Do not mark the 0.3.0 release gate complete until this evidence exists.

- [ ] Private `tenet-sandbox` Ed25519 signed path completes end to end.
- [ ] A `verify`-level unavailable required control produces `failure` in the sandbox.
- [ ] Sealed network denial and `TN-SEALED-DIRTY` paths pass on the supported hosted runner.

## Override proof — Captain choose one

**Variant A — prove override in 0.3.0:** A recorder replay may count as 0.3.0 proof for decisions that cannot be observed live. Prove the override on rc.3 after code is fixed if needed. The live re-request remains in 0.3.1 under [L-0058 D2](../../ledger/L-0058-ship-030-defer-second-identity.md).

**Variant B — move override proof to 0.3.1:** Move the override proof to 0.3.1 with the live re-request and other observations deferred under [L-0058 D2](../../ledger/L-0058-ship-030-defer-second-identity.md). Do not claim override proof for 0.3.0.

The Captain keeps one variant and removes the other before release.

## 0.3.1 pending observations

These observations are not 0.3.0 release gates:

- [ ] Fork and second-identity replay pass.
- [ ] Branch protection records `neutral` as satisfied and `failure` as merge-blocking.
- [ ] Merge-queue candidate and supersession behavior pass.
- [ ] Public signing or another approved backend is observed.
- [ ] Hardware person-presence observations are retained if `assure` person-present activation is part of the release claim.

When sandbox evidence is supplied, replace this placeholder with the evidence links and observed outcomes. Do not infer success from fixture tests or a local run.
