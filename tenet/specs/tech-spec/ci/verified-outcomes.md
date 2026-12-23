---
tenet:
  spec: 1
  doc: tech-spec
  level: L2
  version: "0.12"
  owner: ved
sections:
  verified-outcomes:
    state: draft
    digest: sha256:fe8a807b23a700beda2b09edc93e211d989e7afa0da1f5c4c96e89ff79c80da0
    flags: []
---
## Verified outcomes

**Proposed, needs Owner approval (CP-0072, L-0063 items 2 and 3).** The recorder writes the outcome of each merged quick change from the evaluation it has just made. It adds no workflow, permission or approval step.

**When.** Only for a default-branch run of the policy test workflow whose forge-reported conclusion is `success`. This is the run's conclusion, not the card's. With any other conclusion, or none reported, write no outcome.

**Which change.** Each pull request whose merge commit is the tested commit. A push with no such pull request has no outcome. A pull request that changed any file under `<records>/packets/` is not a quick change and gets no outcome here. Otherwise its work ID is `pr-<n>` and its lane is `quick`.

**When nothing is written.** If the evaluation was unavailable, append nothing, so a later run can complete it. That means a missing or refused bundle, a policy that failed to load, a timed-out check, `TN-SEALED-DIRTY`, or a test report that is missing, malformed or has no cases.

**When the claims are satisfied.** All of these hold. Each failure adds its reason to `unsatisfied`:

| Condition | Reason when it fails |
|---|---|
| The description has an acceptance block with at least one item | `no-acceptance` |
| The block has no parse problems | `acceptance-malformed` |
| The forge reports when the description was last edited, or that it never was | `edit-time-unknown` |
| That edit is not later than the merge time; an equal time is allowed | `edited-after-merge` |
| Every item has result `passed` | `item-not-passed:<id>` |
| Every passed item has coverage `confirmed` | `coverage-not-confirmed:<id>` |
| No test case failed, and no check exited non-zero after its tests passed | `tests-failed` |
| `weakening.found` is false | `tests-weakened` |
| `weakening.not_checked` is empty | `weakening-not-checked` |
| `protected` is empty | `protected-changed` |
| `workflow_changed` is false | `workflow-changed` |
| No rule in `enforce` mode would block | `rule-refused:<rule>` |

For the last condition, take each rule's mode from the policy of the change's base at its level (tech-spec §6.1), not from the card, which prints `advise` for the five core rules. The refusal itself is the card's `would_block`.

The edit time must be the description's own. A general "updated" time is not a substitute, because comments, labels and the merge change it. On GitHub this is GraphQL `lastEditedAt` (non-normative).

**Events.** Append to `works/pr-<n>/events/`, in the same records commit as that pull request's proof. Both events have a new ULID, `work: "pr-<n>"` and `by: "tenet-recorder"`:

| Event | `prev` | `time` | `data` |
|---|---|---|---|
| `work.created`, only when the stream has none | `[]` | when the pull request was opened | `{station: "intake", lane: "quick", title}` |
| `work.closed` | the stream's current heads, or the new creation | when the recorder evaluated it | `{station: "close", endpoint, claims: {all_satisfied, unsatisfied}, evaluation_id, tested_commit, pr, signed}` |

`endpoint` is `integrated` when the claims are satisfied, else `implemented-unverified`. `signed` is false below `verify`. Once a stream has a `work.closed` event, never append another: a rerun or a backfill leaves the first outcome in place. If any event file in the stream is invalid, report `TN-SCHEMA`, keep the proof and write no outcome.

**`board/board.json`.** In the same commit, replace `work_outcomes` with one row for each closed `works/` stream: `{work, pr, lane, title, created_at, verified_at, endpoint, claims, evaluation_id, tested_commit, signed}`, sorted by `work`. `created_at` and `verified_at` are the times of the two events. Keep every other field already in the file unchanged. When there is no file, write the [board](../contracts.md#5-proof-card-and-board-models) required fields with empty lists, `read.main` as the tested commit and `read.records` as null. When the file exists but is not valid JSON or fails its schema, report `TN-SCHEMA`, keep the proof and the events, and leave the file as it is. The next run after a repair rebuilds every row from the events. A retry after a rejected push rebuilds the rows from the new tip.

**Reading.** An outcome is history: it says what the recorder found for one merged commit. Readers count a row only when its endpoint is `checked` or `integrated` and `claims.all_satisfied` is true. They label a row with `signed: false` as unsigned. No outcome gives authority for a later change, and an unsigned outcome does not count for V-H1.

**Careful and deep changes.** (CP-0073) Deep changes remain out of scope.

**Eligibility.** At `observe` or `protect`, only the default-branch recorder writes an unsigned careful outcome after merge. Use the successful forge-reported policy test run for the pull request's exact merge commit, its reports, the policy at the forge's base SHA for the merged pull request, and the packet records in the merge tree. The test job runs the checks and the recorder reads the change as data. Diff that base SHA to the merge commit. Require exactly one touched native careful packet with a valid, replayable stream and no held or conflicting events. Use `works/pr-<n>/events/` as for quick changes, with the canonical packet ID in the close data. No unsigned careful outcome is available at `verify` or `assure`.

The quick outcome rules for run, merge association, evaluation availability, event validity, retries and board writes still apply. For an ineligible work item or unavailable evaluation, write no outcome. Report the reason with the evaluation when available: `careful-policy-ineligible`, `run-not-successful`, `run-not-default-branch`, `merge-not-tested`, `careful-packet-ineligible`, `careful-packet-history-invalid` or `evaluation-unavailable`. The quick rule about touching no packets is replaced by careful packet eligibility. The table lists every quick claims row and its careful equivalent. Use approved criteria for the careful evaluation's acceptance items and record its criteria digest. Never take acceptance from the PR description.

| Quick condition | Careful rule and reason |
|---|---|
| Acceptance is present and nonempty | Require nonempty approved criteria acceptance. `criteria-no-acceptance` |
| Acceptance parses without problems | Validate the criteria and require unique case IDs. `criteria-malformed` |
| Description edit time known; description unchanged after merge | Both description checks are replaced by exact approval of definition and criteria at merge. `definition-approval-unproven` |
| Every item passed; coverage confirmed for each | Every approved item must pass its own pass rule on evidence bound to this evaluation, with confirmed coverage. Use `item-not-passed:<id>` or `coverage-not-confirmed:<id>`. |
| No failed test or nonzero check after passing tests | Keep `tests-failed`. |
| Weakening absent; weakening checked | Keep `tests-weakened` and `weakening-not-checked`. |
| No protected paths changed; workflow unchanged | Keep `protected-changed` and `workflow-changed`. |
| No enforcing rule would block | Keep `rule-refused:<rule>` using the base policy. |

**Careful claims.** A completed, applicable evaluation writes `integrated` only when every quick-equivalent and careful claim holds. Otherwise write `implemented-unverified` and the failed claim codes.

1. **Definition approval** (`definition-approval-unproven`). Resolve the recorder's request, presentation, decision and observation for this repository, PR and packet under the merged PR's base policy. Use the permitted Owner account and exact merged definition and criteria digests. Use the forge observation's `created_at`, as in the approval reader. Filter answers to the merge instant, then choose the latest applicable matching approval. Deduplicate exact deliveries. Missing or tied times among distinct applicable answers, disagreeing answers in that history, or a withdrawal effective at merge make the result unproven. A later withdrawal does not change the outcome of the earlier merge. A branch-local approval alone supplies no authority here. Referenced L0/L1/L2 sections must resolve at approval and merge and keep the same approved content. The Owner may approve their own PR below `verify`. Carry the decision's `proof.self_accepted` and show it as `self-accepted`. Referenced sections are those holding the criteria's `implements` IDs and those the definition links to; compare the commit the request was presented on with the merge commit.
2. **Pin and baseline** (`current-pin-invalid`, `baseline-not-failed`, `pinned-case-not-passed:<id>`). Replay the newest pin without falling back. Recompute its digest, check its approval request ID and latest accepted writer assignment, and require its cases to equal every approved criterion whose methods include `test`, with no omissions, duplicates or empty set. Require the pin's nonempty test path/digest list to equal the accepted writer's outputs and the merged files. Require the recorded `git-tree` baseline subject to equal the canonical Tenet subject of the unique merge base of the forge-bound PR head and base revisions used for integration. Missing or ambiguous revisions or merge base fail the baseline claim. Validate the local `fail` record and its exact pinned failure IDs. The recorder checks the record and its binding. CI does not rerun the baseline. The recorder's integrated evaluation must match every pinned case unambiguously to passing results from its pinned files with confirmed coverage.
3. **Accepted roles and judgment** (`careful-result-unproven`, `careful-role-binding-invalid`, `judge-card-not-read-only`, `judge-not-accepted`, `judged-tree-unavailable`, `judged-tree-changed`). Replay the unique newest accepted writer, builder and judge results. A stale or rejecting result never falls back to an older success. Their card digests and assignment digests must be pairwise distinct. The same recorded actor may hold more than one role. The builder names the current pin and writer result. Its outputs match merged files. The judge names the current approval, criteria, pin, writer and builder results. Resolve the judge card digest to the card and read-only step permitted by the base policy and locked kit. Validate the digest of its typed findings and require an explicit accept with zero blockers. Read the judged commit and confirm its tree ID. Fail if either cannot be read. From the judged tree to the merge tree, allow at most the new regular `<records>/packets/<packet-folder>/events/<event-id>.json` containing the selected judge's `evidence.recorded` event of kind `careful-result`. Refuse every other addition and every modification, deletion or rename. This allows the judge receipt to be appended. It cannot alter an approval, pin or earlier role receipt. A squash or rebase may preserve the judged tree. If main advanced and the trees differ beyond that receipt, require fresh judgment.

**Records and writers.** Use the existing shared approval records and packet pin event and JSON. Accepted role results currently live under `.tenet/runs/`, and the closing evaluation does not name its pin. Add these records with the ordinary event envelope and replay rules.

| Missing record | Event and data | Writer |
|---|---|---|
| Accepted role results | Packet `evidence.recorded` with `kind: "careful-result"` and `{role, station, step, attempt, assignment_digest, card_digest, actor, result_digest, approval_ref, definition_digest, criteria_digest}`. `role` is `test-writer`, `builder` or `judge`. The test writer adds `{cases, outputs}`; the builder adds `{pin_event, pin_id, pin_digest, writer_result_event, outputs}`. Outputs are paths and digests. The judge adds `{pin_event, pin_id, pin_digest, writer_result_event, builder_result_event, judged_commit, judged_tree, verdict, findings, findings_digest, blocking_count}`. `result_digest` is the existing `sha256:` digest of the RFC 8785 canonical accepted result, before the stored digest is added. `findings_digest` uses the same canonicalization on the accepted ordered `findings` array. Derive the blocking count from the typed findings. | The result-acceptance command writes the event from the accepted assignment, receipt and result. It reserves this event kind against agent proposals and reuses the event on retry. |
| Evidence used to close the PR | Recorder `work.closed` carries the existing fields, `signed: false`, and `x-careful: {packet, approval_ref, definition_digest, criteria_digest, pin_event, pin_id, pin_digest, writer_result_event, builder_result_event, judge_result_event, passed_cases, self_accepted, shared_roles, baseline_source}`. `approval_ref` is `{request_id, decision_key}`. `passed_cases` is the sorted set of successfully matched pinned IDs. `shared_roles` lists the recorded actor and the sorted roles for each actor with more than one role. `baseline_source` is `"recorded-local"` when established. For `integrated`, all fields are required. For `implemented-unverified`, include the packet and each field established by the evaluation. | The default-branch recorder writes the close record with the proof and board update and binds it to `evaluation_id` and `tested_commit`. |

Set `lane: "careful"` on the creation and board row. Copy the close's packet, `self_accepted`, `shared_roles` and `baseline_source` fields into the board row. Show `unsigned`, any `self-accepted` or shared-role labels, and “baseline recorded locally. CI did not rerun it” in both the board and the announcement gate. The gate may count an unsigned integrated careful outcome. It never counts for V-H1. Access to a shared Owner account establishes account attribution only. Role, card and assignment records establish recorded roles and assignments. They do not establish distinct people, isolated credentials or independent execution.
