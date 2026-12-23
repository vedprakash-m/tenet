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
    digest: sha256:55bd89901dffc6a99b2669623de591f0da24f7673f729bf50043fdebc1bc916c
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

**Careful and deep changes.** **Proposed, needs Owner approval (CP-0073).** Until this contract is approved and built, careful changes get no outcome. Deep changes remain out of scope.

**When and which change.** At `observe` or `protect`, the default-branch recorder may write an unsigned careful outcome after merge. Use the forge-associated merge commit, the policy from the pull request's base commit, the native packet's records in the merge tree, and the reports from the successful default-branch policy test run for that commit. The recorder reads the change as data. The test job runs the checks. Apply all quick-change rules above except the lane and packet eligibility. The pull request must change exactly one native packet with a valid, replayable event stream in the careful lane. Use its canonical work ID. Imported packets, a second touched packet, and held or conflicting record histories are ineligible. There is no unsigned path at `verify` or `assure`.

**Careful claims.** In addition to all quick claims, require all of the following.

1. The latest applicable Owner-account decision at the merge approves this pull request and this packet. Resolve it from the recorder's request, presentation, decision and forge observation in the shared records. Check the permitted Owner account and policy revision against the base policy and bind both the definition and criteria digests to the merged Git blobs. The decision must be effective by the merge time. A withdrawal, unresolved conflict, missing binding or branch-local approval alone supplies no approval.
2. The current `pin` evidence event and pin JSON bind that approval and the newest accepted test-writer result. Select the newest replayed pin record and recompute the pinned JSON digest. The pin must name the approval's request ID, bind the accepted writer's assignment digest, and agree with the writer's nonempty case and file lists. Every pinned file must match its recorded digest at the merge. The baseline record in the pin must identify the no-change tree, report `fail` and name exactly the pinned cases as failures under the baseline rules in [Agents](../agents.md#6-adapters-and-the-reference-runner-010). The recorder checks that record and its references. It does not repeat the baseline. In the default-branch evaluation, every pinned case must match a passing result from the pinned test files with confirmed coverage. A missing, ambiguous, skipped or errored case fails this claim.
3. Take the unique newest accepted result for each of test writer, builder and judge by replay of the packet events. Never fall back to an older result on a failed match. Require pairwise different card digests and assignment digests. The accepted builder result names the same pin, and its recorded outputs match the merged files. The accepted judge result explicitly accepts with zero blockers and names the same approval, criteria, pin, writer and builder results. Compare the judged Git tree with the merge tree. Only this packet's append-only event files may differ. A different code, specification, definition, criteria or test tree needs a fresh judgment.

**Records.** Existing approval records and the `evidence.recorded` event with `kind: "pin"` and its pin JSON remain the source for approval and the recorded baseline. Accepted result receipts currently live under `.tenet/runs/` and the merge outcome does not say which pin it used. Add the following records. Use ordinary event envelopes with the packet's current heads as parents for local writes. Replay and validate the references before use.

| Missing record | Event and data | Writer |
|---|---|---|
| Accepted results for test writer, builder and judge | Packet `evidence.recorded` with `kind: "careful-result"` and `{role, station, step, attempt, assignment_digest, card_digest, actor, result_digest, approval_ref, definition_digest, criteria_digest}`. `role` is `test-writer`, `builder` or `judge`. For the test writer add `{cases, outputs}`, where `outputs` carries paths and digests. For the builder add `{pin_event, pin_id, pin_digest, writer_result_event, outputs}`. For the judge add `{pin_event, pin_id, pin_digest, writer_result_event, builder_result_event, judged_commit, judged_tree, verdict, blocking_count}`. The judge's findings determine `verdict` and `blocking_count`. | Tenet's local result-acceptance command appends the typed event from the accepted assignment, receipt and result. It owns this event kind and refuses it in agent-proposed events. Retries reuse the same event. |
| Pin and cases used for the closing evaluation | Recorder `work.closed` for an integrated careful outcome has the existing fields and `x-careful: {packet, approval_ref, definition_digest, criteria_digest, pin_event, pin_id, pin_digest, writer_result_event, builder_result_event, judge_result_event, passed_cases}`. `approval_ref` is `{request_id, decision_key}` and identifies the selected shared decision, and `passed_cases` is the sorted set of pinned case IDs matched in the recorder's evaluation. | The default-branch recorder binds these fields to `evaluation_id` and `tested_commit` and writes them with the proof and board update. |

Use the existing outcome stream, idempotency and board rules with `lane: "careful"` on the creation and the row. Append nothing while the evaluation is unavailable. On a completed, applicable evaluation, write `integrated` only when every claim holds, otherwise `implemented-unverified` with the failed claims. An unsigned integrated outcome has `signed: false`. The announcement gate may count it as careful and must display it as unsigned. The Owner account may be shared, so its recorded decision establishes account attribution only. Local role, card, assignment and baseline records are self-reported provenance. Distinct recorded cards and assignments do not establish distinct people, separate credentials or independent execution. An unsigned careful outcome never counts for V-H1.
