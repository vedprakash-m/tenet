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
    digest: sha256:731c6aab6163a93946d5d08f1fa740d13607820603135ef412525b0b1a9d7eef
    flags: []
---
## Verified outcomes

**Proposed, needs Owner approval (CP-0072, L-0063 item 2).** After a green run of the policy test workflow on the default branch, the recorder writes the outcome of each merged change. It uses the evaluation it has just made for the tested commit. It adds no workflow, permission or approval step.

**Find the change.** Take each pull request whose merge commit is the tested commit. A default-branch push with no such pull request has no outcome. If the pull request changed any file under `<records>/packets/<alias>-*/`, it is not a quick change: write no `works/` events for it and use *Careful and deep changes* below. Otherwise its work ID is `pr-<n>` and its lane is `quick`.

**Quick changes.** The claims are satisfied only when all of these hold:

1. The description has an acceptance block with at least one item and no parse problems.
2. The description was not edited after the merge. If the forge cannot report the last edit time, this is unknown and does not hold.
3. Every item has result `passed` and coverage `confirmed`.
4. The test report is `ok` with no failed case, and `weakening.found` is false.
5. No enforced rule refuses.

Append two events to `works/pr-<n>/events/`, in the same records commit as the proof:

| Event | `time` | `data` |
|---|---|---|
| `work.created` | when the pull request was opened | `{station: "intake", lane: "quick", title}` |
| `work.closed`, with `prev` naming the creation or the stream's current heads | when the recorder evaluated it | `{station: "close", endpoint, claims: {all_satisfied, unsatisfied: [reason]}, evaluation_id, tested_commit, pr, signed}` |

`endpoint` is `integrated` when the claims are satisfied, else `implemented-unverified`. `unsatisfied` names each condition that failed: `no-acceptance`, `edited-after-merge`, `edit-time-unknown`, `item-not-passed:<id>`, `tests-failed`, `tests-weakened` or `rule-refused:<rule>`. `signed` is false below `verify`.

If the evaluation itself was unavailable (missing bundle, policy that failed to load, timed-out check), append nothing, so a later run can complete it. Once a stream has a `work.closed` event, never append another: a rerun or backfill leaves the first outcome in place. An existing `work.created` event is reused. An event file that fails its schema stops the write with `TN-EV-*` and leaves the stream unchanged.

**Careful and deep changes.** The packet's own events on the default branch are the source. Read them at the tested commit and never copy them to `works/`. A packet has a verified outcome only when all of these hold:

1. Replay (kernel §1) returns `checked` or `integrated`, with no conflict and no held event.
2. An Owner's `approve-definition` decision binds the current definition and criteria.
3. Independent tests are pinned, and the closing evaluation used those pins.
4. A read-only judge result is accepted for the tested revision, from an actor other than the builder.

A packet with no native events, including every imported packet, has no outcome.

**`board/board.json`.** In the same records commit, write a valid [board](../contracts.md#5-proof-card-and-board-models) with its required fields and `work_outcomes`, rebuilt from every `works/` stream and packet, never edited in place. Each row is `{work, pr, lane, created_at, verified_at, endpoint, claims, evaluation_id, tested_commit, signed}`, sorted by `work`. `verified_at` is the time of the `work.closed` event. Include rows with endpoint `implemented-unverified`: readers show them and never count them as verified. A retry after a rejected push rebuilds the file from the new tip.

**Limits.** An unsigned outcome shows what the recorder saw. It is not evidence that nobody could forge it, so it does not count for V-H1 (L-0063 item 3).
