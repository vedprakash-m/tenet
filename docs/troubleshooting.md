# Troubleshooting

This page names recorder, signing, stale-delivery and runner findings.

## Package and lock

### Package and lock disagree

Run:

~~~sh
tenet doctor
tenet upgrade
~~~

Review the changes with `git diff`, then commit every file it changed. After you install a new version, `TN-KIT-EDITED` before you have run `tenet upgrade` can simply mean that the lock is older than the package. If the registry is unavailable, use `tenet init --offline` or `tenet upgrade --offline` only for a package whose integrity you have checked; the lock records local integrity.

## Runner

### If the runner says it is busy

`TN-RUNNER-BUSY` can mean the work is waiting for a person or the recorder, or that a runner process still owns it. Check `tenet-runner status <work>` and read its recovery message before retrying. If it says it is waiting for the recorder to post an approval request, wait; if it says it is waiting for a person, follow the named action. If the old process is still running, wait for it to finish. If the old process is gone and the runner cannot confirm that, first check that it has stopped, then use `tenet-runner stop <work> --release-uncertain`. This records your confirmation; it does not stop a live process. Do not use it while the old process is still running.

## Test reports

### `TN-REPORT-MISSING`

The configured report file was not found. Run the configured test command, create the report at `report_path`, or check whether `report_from: stdout` should be used.

### `TN-REPORT-MALFORMED`

The report is unreadable or does not match the selected report format. Fix the JUnit, Jest, CTRF, go-test-json or other report format and rerun the check.

### `TN-SEALED-DIRTY`

A sealed test check changed a tracked file after the subject was measured. Remove working-tree writes from setup or test commands and rerun the sealed workflow.

## Recorder bundles

### `TN-RECORD-BUNDLE`

The recorder refused a workflow bundle. This can happen when the repository, run ID, attempt, workflow name or file, tested revision, target revision, matrix shard or candidate metadata do not match.

Confirm that `ci.test_workflow` names the test workflow or workflow file accepted by the recorder. Run the test workflow again, then rerun the recorder delivery. Do not treat a bundle refusal as a passing test.

### `TN-RECORD-STALE-DELIVERY`

A workflow run named pull requests, but every listed pull request now has a different head SHA. The recorder does not publish a proof card or signed receipt for this stale pull-request delivery.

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

Check Git write and push permissions for `refs/tenet/evidence` and `refs/tenet/records`. Rerun the recorder delivery, then compare the proof and evidence refs before retrying.

## Error-code index

The CLI also uses these exact `TN-*` codes. The cause is the named state or invalid input; the fix is to correct that input or recover the named repository or evidence state.

| Family | Codes | Cause | Fix |
|---|---|---|---|
| Acceptance | `TN-ACC-DUP-ID`, `TN-ACC-MISSING-ID`, `TN-ACC-UNPASSED` | Acceptance IDs repeat or are missing, or an acceptance item has no passing tagged test. | Renumber or add IDs and pass the tagged tests for every unpassed item. |
| Backtest | `TN-BACKTEST-INCOMPLETE` | The backtest cohort is missing coverage or records. | Complete the missing cohort records before making the threshold claim. |
| Blessing | `TN-BLESS-INFERRED`, `TN-BLESS-NO-TTY`, `TN-BLESS-OPEN-CONFLICT` | Inferred text, no interactive terminal or unresolved conflicts prevent blessing. | Review inferred items, run in a terminal and resolve conflicts before retrying. |
| Context budget | `TN-BUDGET`, `TN-BUDGET-WARN` | A file reaches or exceeds its token budget. | Split or trim the file, or reduce the selected context. |
| Citations | `TN-CITE-FILE`, `TN-CITE-HEADING`, `TN-CITE-RANGE`, `TN-CITE-TEST` | A citation does not resolve to an existing file, heading, range or test. | Update the citation or restore the named file or test. |
| Decision | `TN-DEC-ACTOR`, `TN-DEC-AMBIGUOUS`, `TN-DEC-CONFLICT`, `TN-DEC-EXPIRED`, `TN-DEC-KEY-REVOKED`, `TN-DEC-SELF-VERIFY`, `TN-DEC-STALE` | The reply is unauthorized, ambiguous, conflicting, expired, stale or self-approved. | Use an authorized owner, name the exact evaluation, and reply before it expires with an active key. |
| Environment | `TN-ENV-GIT`, `TN-ENV-GIT-FAILED`, `TN-ENV-LINE-ENDINGS`, `TN-ENV-NO-COMMIT`, `TN-ENV-NODE`, `TN-ENV-NOT-GIT`, `TN-ENV-OFFLINE`, `TN-ENV-REGISTRY` | Git, Node, repository state, line endings or registry/network state is incompatible. | Install or configure the required tool, normalize line endings, create a commit or rerun with the required network mode. |
| Event graph | `TN-EV-CROSS-WORK`, `TN-EV-CYCLE`, `TN-EV-DUP`, `TN-EV-NO-CREATE`, `TN-EV-ORPHAN`, `TN-EV-RESOLVE` | Work events cross boundaries, cycle, duplicate, lack a creator, miss predecessors or omit conflict heads. | Correct or resolve the event graph and keep one canonical event for each ID. |
| Gates | `TN-GATE-APPROVE-NOT-EVIDENCE`, `TN-GATE-CLAIM`, `TN-GATE-CONFLICT`, `TN-GATE-FROZEN`, `TN-GATE-REVIEW`, `TN-GATE-SELF-WAIVE`, `TN-GATE-STOP`, `TN-GATE-TRUST`, `TN-GATE-UNKNOWN` | A gate lacks evidence or authority, conflicts with another state, is frozen, or cannot determine applicability. | Supply evidence or a valid decision, resolve conflicts or review, and define missing policy applicability. |
| Health | `TN-HEALTH-BASELINE`, `TN-HEALTH-CONFIG-CHANGED`, `TN-HEALTH-INCOMPATIBLE`, `TN-HEALTH-PROVENANCE`, `TN-HEALTH-REGRESSED` | A baseline, report configuration, provenance or health result is missing or incompatible. | Restore the pinned baseline/configuration, supply complete report provenance and fix the regression or obtain a valid waiver. |
| Init and kit | `TN-INIT-EXISTS`, `TN-INIT-NO-TTY`, `TN-KIT-EDITED`, `TN-KIT-INVALID`, `TN-KIT-MISSING`, `TN-LOCK-INVALID`, `TN-LOCK-MISSING`, `TN-LOCK-MISMATCH` | Setup files collide, need confirmation, or the kit/lock is missing or changed. | Review or restore the files, run interactively or with `--force`/`--yes`, and run `tenet upgrade` or `tenet init`. |
| Internal and migration | `TN-INTERNAL`, `TN-MIG-LEGACY` | Tenet hit an internal defect or legacy migration facts need conversion. | Report `TN-INTERNAL` with command details. Repair or migrate the legacy record data. |
| Path | `TN-PATH-ESCAPE` | A path resolves outside the repository. | Use a relative path inside the repository and avoid symlink escapes. |
| Policy | `TN-POLICY-ALPHA0-CAP`, `TN-POLICY-BRANCH`, `TN-POLICY-INCOMPATIBLE`, `TN-POLICY-LEVEL-UNAVAILABLE`, `TN-POLICY-LOOSEN`, `TN-POLICY-MISSING`, `TN-POLICY-RULE`, `TN-POLICY-RULE-DECISION`, `TN-POLICY-SCHEMA`, `TN-PROTECTED` | Policy is missing, malformed, incompatible or protected, or a stricter mode lacks approval. | Repair `tenet.yaml`, record the approved change-policy decision or undo the protected change. |
| Removal | `TN-REMOVE-NO-TTY` | Removal needs confirmation but no interactive terminal is available. | Run in a terminal or pass `--yes` only after reviewing the plan. |
| Schema and findings | `TN-SCHEMA` | Input or a file does not match the pinned JSON schema. | Correct the named pointer or schema field and rerun. |
| Specification structure | `TN-SPEC-BLESSED-COPY`, `TN-SPEC-DUP-ID`, `TN-SPEC-DUP-SECTION`, `TN-SPEC-INFERRED`, `TN-SPEC-MISSING-ID`, `TN-SPEC-NO-FRONT`, `TN-SPEC-REQ-META`, `TN-SPEC-UNCOVERED-VISION`, `TN-SPEC-VISION-WAITS-FOR-PRD` | Blessed text, IDs, front matter, inferred statements or requirement metadata are invalid or incomplete. | Run `tenet fix`, repair IDs/front matter/citations and bless the required PRD or vision sections. |
| Subject | `TN-SUBJ-DIRTY` | The working tree has uncommitted subject changes. | Commit or isolate the changes before the result or proof command. |
| Usage | `TN-USAGE-AGENT`, `TN-USAGE-BLESS`, `TN-USAGE-BOARD`, `TN-USAGE-BUDGET`, `TN-USAGE-COMMAND`, `TN-USAGE-CONTEXT`, `TN-USAGE-CWD`, `TN-USAGE-DOCTOR`, `TN-USAGE-FIX`, `TN-USAGE-LEVEL`, `TN-USAGE-MCP`, `TN-USAGE-ONBOARD`, `TN-USAGE-OPTION-VALUE`, `TN-USAGE-REF`, `TN-USAGE-REMOVE`, `TN-USAGE-RULES`, `TN-USAGE-SPLIT`, `TN-USAGE-UNKNOWN-FLAG`, `TN-USAGE-UPGRADE`, `TN-USAGE-VERIFY`, `TN-USAGE-WORK` | A command, flag, argument, ref or work selection is invalid. | Run `tenet --help` or `tenet <command> --help`, provide the required value and retry. |
| Waiver | `TN-WAIVER-EXPIRED` | A health waiver expired. | Fix the regression or obtain a fresh forge-verified waiver. |
| Work | `TN-WORK-ATTEMPT`, `TN-WORK-AUTHORITY`, `TN-WORK-DUPLICATE`, `TN-WORK-EDGE`, `TN-WORK-EXISTS`, `TN-WORK-LEASE`, `TN-WORK-PIN`, `TN-WORK-STALE` | The work attempt, actor, edge, identity, lease or test pin is invalid or stale. | Use the current work and attempt, coordinate with the lease owner and re-run the named step or pin. |
