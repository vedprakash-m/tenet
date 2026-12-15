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

### `TN-ENV-LINE-ENDINGS`

Git rejects or rewrites a file because its line endings conflict with `.gitattributes` or `core.safecrlf`. Normalize the named file to the configured line endings and rerun the command. Use `tenet upgrade` when managed attributes or files need repair.

### `TN-ENV-GIT-FAILED`

A Git command failed. The finding includes the command and Git's detail. Check repository state, permissions and Git configuration, resolve the underlying Git error and retry.

## Error-code reference

The CLI emits `TN-*` findings for usage, environment, policy, specification, work and evidence problems. Read the code, fix or supply the named input, and rerun the command. Wildcard entries cover a family of related codes.

### Usage and command input

| Code | Meaning | What to do |
|---|---|---|
| `TN-USAGE-*`, `TN-USAGE-COMMAND`, `TN-USAGE-UNKNOWN-FLAG`, `TN-USAGE-OPTION-VALUE` | The command, positional argument or flag is invalid or unsupported. | Run `tenet --help` or the command's `--help`, remove unknown flags and provide required values. |
| `TN-USAGE-WORK` | Work selection or the work request is invalid. | Pass `--work <alias>` or switch to the work's branch. |
| `TN-USAGE-AGENT` | Agent command input or card selection is invalid. | Use `tenet agent check [card] [--json]` and provide a known card. |
| `TN-USAGE-BLESS`, `TN-BLESS-NO-TTY` | Bless input is invalid or no interactive terminal is available. | Use `--doc` or `--section`, or run in an interactive terminal. |
| `TN-USAGE-BOARD` | Board options or the requested view are invalid. | Use `--all`, `--since`, `--fetch` or `--open` as shown in `tenet board --help`. |
| `TN-USAGE-CONTEXT`, `TN-USAGE-BUDGET` | Context selection or the requested token budget is invalid. | Use supported paths, IDs or a positive budget and rerun `tenet context --help`. |
| `TN-USAGE-CWD` | The `--cwd` target is missing or invalid. | Pass a repository directory that exists. |
| `TN-USAGE-DOCTOR` | Doctor input is invalid. | Run `tenet doctor` without unsupported positional input. |
| `TN-USAGE-FIX` | Fix input is invalid. | Rerun `tenet fix --dry-run` or `tenet fix --diff`. |
| `TN-USAGE-LEVEL`, `TN-USAGE-RULES` | The level or rule mode is invalid. | Use `observe`, `protect`, `verify` or `assure` for level; use `observe`, `advise` or `enforce` for rules. |
| `TN-USAGE-MCP` | MCP protocol mode received unsupported arguments or options. | Run `tenet mcp` alone over stdio. |
| `TN-USAGE-ONBOARD` | Onboard input or layout is invalid. | Use `--inventory-only`, `--refresh`, `--layout one-file`, `--layout separate`, `--card` or `--pr <number>`. |
| `TN-USAGE-REF` | A Git ref or pull-request reference is invalid. | Supply a resolvable ref or numeric pull-request value. |
| `TN-USAGE-REMOVE` | Remove input is invalid or confirmation is unavailable. | Run interactively or pass `--yes`. |
| `TN-USAGE-SPLIT` | Split input is missing or malformed. | Supply both `<document>` and `<section>`. |
| `TN-USAGE-UPGRADE` | Upgrade input is invalid. | Run `tenet upgrade` without unsupported arguments. |
| `TN-USAGE-VERIFY` | Verify mode or input is invalid. | Choose `--local`, `--run-checks`, `--bundle` or `--record`. |

### Environment

| Code | Meaning | What to do |
|---|---|---|
| `TN-ENV-GIT` | Git is missing or older than 2.40. | Install Git 2.40 or newer and retry. |
| `TN-ENV-GIT-FAILED` | A Git command failed. | Check repository state, permissions and Git configuration, then retry. |
| `TN-ENV-LINE-ENDINGS` | File line endings conflict with Git configuration. | Normalize the file and `.gitattributes`; rerun or use `tenet upgrade` for managed files. |
| `TN-ENV-NO-COMMIT` | The repository has no commit. | Make a first commit, then rerun the command. |
| `TN-ENV-NODE` | Node.js is older than 22. | Install Node.js 22 or newer. |
| `TN-ENV-NOT-GIT` | The target is not a Git repository. | Run `git init` or execute Tenet from inside a Git repository. |
| `TN-ENV-OFFLINE` | A network command was run with `--offline`. | Rerun without `--offline`, or use an allowed offline command. |
| `TN-ENV-REGISTRY` | Package integrity could not be verified because the registry was unreachable. | Check network or proxy access, or use `--offline` only for an integrity you have checked. |
| `TN-PATH-ESCAPE` | A path resolves outside the repository. | Use a relative path inside the repository without a symlink escape. |

### Specification and kit

| Code | Meaning | What to do |
|---|---|---|
| `TN-SPEC-BLESSED-COPY` | Blessed text is not represented by the current draft. | Restore or intentionally update the blessed copy through blessing. |
| `TN-SPEC-DUP-ID`, `TN-SPEC-DUP-SECTION`, `TN-SPEC-MISSING-ID`, `TN-SPEC-NO-FRONT`, `TN-SPEC-REQ-META` | Specification identifiers, sections or required front matter are invalid or missing. | Repair the named section or metadata and rerun `tenet check`. |
| `TN-SPEC-INFERRED`, `TN-SPEC-UNCOVERED-VISION`, `TN-SPEC-VISION-WAITS-FOR-PRD` | Specification text or vision coverage is incomplete or inferred. | Resolve the named intent or coverage gap, then bless or check again. |
| `TN-BLESS-INFERRED`, `TN-BLESS-OPEN-CONFLICT` | Blessing is blocked by inferred statements or unresolved conflicts. | Edit or adopt inferred items, and resolve conflicts or open questions. |
| `TN-CITE-FILE`, `TN-CITE-HEADING`, `TN-CITE-RANGE`, `TN-CITE-TEST` | A citation does not resolve to a file, heading, line range or test. | Correct the citation and rerun `tenet check`. |
| `TN-BUDGET`, `TN-BUDGET-WARN` | A specification file exceeds or approaches its token budget. | Split or trim the file. |
| `TN-ACC-DUP-ID`, `TN-ACC-MISSING-ID`, `TN-ACC-UNPASSED` | Acceptance items are duplicated, unidentified or not passing. | Renumber items, add IDs and add or repair tagged tests. |
| `TN-KIT-EDITED`, `TN-KIT-INVALID`, `TN-KIT-MISSING` | Vendored kit content differs, is invalid or is absent. | Restore the kit or run `tenet upgrade`. |
| `TN-LOCK-INVALID`, `TN-LOCK-MISSING`, `TN-LOCK-MISMATCH` | The lock is absent, malformed or differs from the installed package. | Regenerate with `tenet init` or refresh with `tenet upgrade`. |
| `TN-INIT-EXISTS`, `TN-INIT-NO-TTY`, `TN-REMOVE-NO-TTY` | Managed setup collides or a terminal confirmation is unavailable. | Review the file, rerun with `--force` or `--yes`, or use an interactive terminal. |
| `TN-SCHEMA`, `TN-INTERNAL`, `TN-MIG-LEGACY` | Input or migration data is malformed; an internal defect occurred; or legacy migration facts need conversion. | Repair input or migration data. Report `TN-INTERNAL` with command and error details. |

### Policy and gates

| Code | Meaning | What to do |
|---|---|---|
| `TN-POLICY-*`, `TN-POLICY-MISSING`, `TN-POLICY-SCHEMA`, `TN-POLICY-INCOMPATIBLE` | Policy is missing, malformed or incompatible. | Repair `tenet.yaml`, policy files or decision data, then rerun. |
| `TN-POLICY-RULE-DECISION`, `TN-POLICY-BRANCH`, `TN-POLICY-LOOSEN`, `TN-POLICY-RULE`, `TN-POLICY-ALPHA0-CAP`, `TN-POLICY-LEVEL-UNAVAILABLE` | A policy change needs authorization or an unavailable mode cannot be selected. | Record the approved change policy and use a level or mode supported by the pinned contract. |
| `TN-PROTECTED`, `TN-WAIVER-EXPIRED`, `TN-GATE-*` | Protected policy or a gate is blocking the change, or an existing waiver expired. | Resolve the named gate or obtain a valid authorized decision. |
| `TN-GATE-APPROVE-NOT-EVIDENCE`, `TN-GATE-CLAIM`, `TN-GATE-CONFLICT`, `TN-GATE-FROZEN`, `TN-GATE-REVIEW`, `TN-GATE-SELF-WAIVE`, `TN-GATE-STOP`, `TN-GATE-TRUST`, `TN-GATE-UNKNOWN` | The gate lacks evidence, has conflicts or review work, is frozen or has unknown applicability. | Supply evidence or decisions, resolve conflicts/review, or define the missing policy applicability. |
| `TN-HEALTH-BASELINE`, `TN-HEALTH-CONFIG-CHANGED`, `TN-HEALTH-INCOMPATIBLE`, `TN-HEALTH-PROVENANCE`, `TN-HEALTH-REGRESSED` | Health configuration, provenance or a regression is invalid or incompatible. | Restore the baseline/configuration, emit valid report provenance or resolve the regression. |
| `TN-DEC-ACTOR`, `TN-DEC-AMBIGUOUS`, `TN-DEC-CONFLICT`, `TN-DEC-EXPIRED`, `TN-DEC-KEY-REVOKED`, `TN-DEC-SELF-VERIFY`, `TN-DEC-STALE` | A forge decision reply is from an ineligible actor, ambiguous, conflicting, expired, signed with a revoked key, self-approved or stale. | Obtain an authorized reply for the current evaluation and signed by an active owner key. |

### Work events and leases

| Code | Meaning | What to do |
|---|---|---|
| `TN-WORK-*` and `TN-EV-*` | Work state, authority, an event or event graph is invalid or stale. | Use `tenet next`, `status`, `inspect` or `resolve`; coordinate with the lease owner or restore a canonical event. |
| `TN-WORK-ATTEMPT`, `TN-WORK-PIN`, `TN-WORK-STALE`, `TN-WORK-DUPLICATE` | The result is stale or duplicate, or the test pin is not accepted. | Discard stale output, reassign or re-pin tests, and retry only the current attempt. |
| `TN-WORK-EDGE`, `TN-WORK-AUTHORITY`, `TN-WORK-EXISTS`, `TN-WORK-LEASE` | The move, actor or work identity is invalid or conflicted. | Use a legal station edge, obtain the required authority or coordinate with the lease holder. |
| `TN-EV-CROSS-WORK`, `TN-EV-CYCLE`, `TN-EV-NO-CREATE`, `TN-EV-ORPHAN`, `TN-EV-RESOLVE`, `TN-EV-DUP` | Event data crosses work boundaries, cycles, has no creator, lacks predecessors or conflicts. | Correct the event graph and keep canonical events. |
| `TN-SUBJ-DIRTY` | A work subject has uncommitted changes that would make a result ambiguous. | Commit or otherwise isolate the subject before rerunning. |

### Evidence and recorder

| Code | Meaning | What to do |
|---|---|---|
| `TN-REPORT-MISSING`, `TN-REPORT-MALFORMED` | The configured test report is missing or invalid. | Run the test command and repair or select the report format. |
| `TN-SEALED-DIRTY` | A sealed test wrote tracked files. | Remove test/setup writes and rerun the sealed workflow. |
| `TN-RECORD-BUNDLE`, `TN-RECORD-STALE-DELIVERY`, `TN-RECORD-TIP` | A recorder bundle, stale PR delivery or records-ref tip is invalid. | Verify bundle metadata and PR head, rerun the current workflow and check recorder write permissions. |
| `TN-BACKTEST-INCOMPLETE`, `TN-WEAK-*` | Evidence is incomplete or a weaker guarantee is being reported. | Complete missing evidence or do not claim the stronger guarantee. |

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
