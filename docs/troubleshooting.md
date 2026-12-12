# Troubleshooting

This page names recorder, signing and stale-delivery findings that can appear in 0.3.0.

## Package and lock

### Package and lock disagree

Run:

~~~sh
tenet doctor
tenet upgrade
~~~

Review the upgrade plan and commit the regenerated lock and managed workflows. If the registry is unavailable, use `tenet init --offline` or `tenet upgrade --offline` only for a package whose integrity you have checked; the lock records local integrity.

## Test reports

### `TN-REPORT-MISSING`

The configured report file was not found. Run the configured test command, create the report at `report_path`, or check whether `report_from: stdout` should be used.

### `TN-REPORT-MALFORMED`

The report is unreadable or does not match the selected report format. Fix the JUnit, Jest, CTRF, go-test-json or other report format and rerun the check.

### `TN-SEALED-DIRTY`

A sealed test check changed a tracked file after the subject was measured. Remove working-tree writes from setup or test commands and rerun the sealed workflow.

## Recorder bundles

### `TN-RECORD-BUNDLE`

The recorder refused a workflow bundle. Common causes are mismatched repository, run ID, attempt, workflow name or file, tested revision, target revision, matrix shard or candidate metadata.

Confirm that `ci.test_workflow` names the test workflow or workflow file accepted by the recorder. Run the test workflow again, then rerun the recorder delivery. Do not treat a bundle refusal as a passing test.

### `TN-RECORD-STALE-DELIVERY`

A workflow run named pull requests, but every listed pull request now has a different head SHA. The recorder does not publish a proof card or signed receipt for this stale ordinary PR delivery.

It returns `evaluation_id: null`, `conclusion: neutral` and `wrote: false`, with this finding as a warning. Wait for a test run on the current pull-request head. If the branch was force-pushed back to an older tested SHA, rerun the workflow for the current head.

### `TN-RECORD-TIP`

The board read saw a records-ref tip drift between expected and actual values. Run:

~~~sh
tenet board --fetch
~~~

and retry the board read. If the drift repeats, check concurrent recorder runs and write permissions for the records ref.

## Signing

### `unsigned` with `failure`

At `verify` or `assure`, missing or unusable signing material produces no signed receipt. Check:

- `TENET_SIGNING_BACKEND` is unset (the default is `ed25519`) or explicitly set to `ed25519`;
- `TENET_SIGNING_KEY` is present as a protected Actions secret and contains an Ed25519 private PEM;
- `TENET_SIGNING_KEY_ID`, if set, is used consistently when signing and verifying;
- the evidence store can be read and written.

Do not put a real private key in `tenet.yaml`, the repository or a pull-request message.

Setting `TENET_SIGNING_BACKEND=sigstore` or `oidc` does not activate a public signing fallback in 0.3.0. The installed private-key path does not support those backends, so signing fails.

### Key ID mismatch

`verifyReceipt` returns `evidence_state: "unsigned"` when the receipt envelope's `key_id` is different from the key object or when `store_path` does not match the receipt. Give the public key object the same explicit `key_id` used by `TENET_SIGNING_KEY_ID`. If no explicit ID was used, the expected ID is `sha256:<fingerprint>` of the public key's DER encoding.

### SDK-only `ERR_SIGNING_KEY`

The SDK throws `ERR_SIGNING_KEY` when a signing backend and private key do not form a supported signing pair. In 0.3.0, use `ed25519` with an Ed25519 private PEM.

The installed recorder catches that signing error and does not show `ERR_SIGNING_KEY` to the user. At `verify` or `assure`, it instead adds `unsigned` and concludes `failure`.

### `results not kept`

The recorder could not confirm that a proof, candidate or evidence record was kept. Signing happens before the evidence-store write, so a storage failure does not prove that no signed receipt exists: an identical receipt may already be at its immutable path.

Check Git write and push permissions for `refs/tenet/evidence` and `refs/tenet/records`, rerun the recorder delivery, and compare the proof and evidence refs before retrying.
