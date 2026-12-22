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

**Careful and deep changes.** They get no outcome yet, and no reader may infer one. Packet events do not record which pinned tests the closing evaluation used, or that a judge other than the builder accepted the tested revision. A separate contract must add those records first.
