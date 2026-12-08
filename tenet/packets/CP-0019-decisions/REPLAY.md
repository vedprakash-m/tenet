# CP-0019 sandbox replay

For L-0056 D4, use [sandbox-replay-runbook.md](sandbox-replay-runbook.md): private `tenet-sandbox` for Ed25519 signing and public-sandbox replay for branch protection, CI §10, the CP-0040 fork and Sigstore.

This runbook executes the CP-0019 Proving replay against an isolated repository named `tenet-sandbox`. It exercises native approval, reply approval, stale edit, ambiguous reply, ready, draft, and close. It never merges, tags, publishes, reads a token, or touches issues or pull requests by existing number.

## Preconditions

- Node 22 or later and GitHub CLI are on `PATH`.
- The active repository contains this packet unchanged, including `tenet/packets/CP-0019-decisions/definition.md`.
- The sandbox is accessible as `<owner>/tenet-sandbox`, and its default-branch workflows are the CP-0019 `Tenet decision capture` and `Tenet recorder` workflows.
- The sandbox policy produces decision requests for the L3 definition changes. The ambiguous-reply pull request must produce two eligible requests for its presented evaluation.
- The author can create branches and pull requests, and the approver can review, comment, read Actions, and rerun workflows.
- The author and approver are two different forge accounts. The approver also belongs to an allowed owner entry for the sandbox.

The script uses the active `gh` login only. It never reads `GH_TOKEN`, runs `gh auth token`, or copies credential material into evidence. If `tenet-sandbox` is not accessible under the repository argument, stop without substituting another repository.

## Identity plan

| Step | Identity requirement | Author command phase | Approver command phase |
|---|---|---|---|
| Native approval | **needs a second identity** | Create a ready pull request and wait for its presented request. | Submit the approving native review. |
| Reply approval | **needs a second identity** | Create a ready pull request and wait for its presented request. | Submit `/tenet approve @<evaluation>`. |
| Stale edit | **needs a second identity** | Record the first evaluation, edit the tested revision, and record the new evaluation. | Reply to the historical evaluation. |
| Ambiguous reply | **needs a second identity** | Wait for two eligible requests on the same pull request. | Submit an unqualified `/tenet approve`. |
| Ready | **one identity** | Convert the scenario pull request from draft to ready. | None. |
| Draft | **one identity** | Convert the scenario pull request from ready to draft. | None. |
| Close | **one identity** | Close the scenario pull request without merging. | None. |

The script creates seven isolated branches and pull requests. Every change is a visible replay marker in the CP-0019 definition; it does not modify production code or existing pull requests.

## Dry run

Run this before either identity mutates the sandbox:

```text
node tenet/packets/CP-0019-decisions/replay-sandbox.mjs --identity author --repo <owner>/tenet-sandbox --dry-run
node tenet/packets/CP-0019-decisions/replay-sandbox.mjs --identity approver --repo <owner>/tenet-sandbox --dry-run
```

Dry-run mode exits before any `gh` call and before creating or updating an evidence file.

## Live run

1. Confirm `gh api user --jq .login` shows the author identity. Run:

   ```text
   node tenet/packets/CP-0019-decisions/replay-sandbox.mjs --identity author --repo <owner>/tenet-sandbox
   ```

   The command prints the replay run ID and writes the resumable state under `evidence/sandbox-replay/<run-id>/state.json`. It waits for the request presentations, performs the stale edit, and applies ready, draft, and close. It fails if the required requests or the separate ambiguity fixture do not appear.

2. Switch the active `gh` account to the second identity using the normal `gh` account-selection command. Confirm the login with `gh api user --jq .login`. Run:

   ```text
   node tenet/packets/CP-0019-decisions/replay-sandbox.mjs --identity approver --repo <owner>/tenet-sandbox --run-id <run-id>
   ```

   Omit `--run-id` to resume the packet's most recent replay for the same repository. The script refuses to continue when the active login equals the author login.

The approver command submits the native review and three replies, waits for all seven workflow deliveries, saves evidence, reruns the same seven workflow runs once, waits for recorder completion, and compares the relevant decision, observation, and work records.

## Evidence

The run directory contains:

- `workflow-payloads/`: the captured `GITHUB_EVENT_PATH` artifact for review and reply events, plus the observed lifecycle command and before/after pull-request responses and trusted workflow-run metadata.
- `trusted-token-evidence/`: workflow path, repository, event, actor, head, attempt, conclusion, and trust checks. The field `credential_material_captured` is always `false`.
- `decision-records/`: before- and after-redelivery requests, presentations, observations, work events, proof records, and indexes read from `refs/tenet/records`.
- `check-conclusions/`: complete check-run responses for every replay head.
- `redelivery-results/result.json`: rerun IDs and attempts, records-ref tips, added or changed paths, and whether relevant records were unchanged.

The script compares `decisions/`, `observations/pr-*/`, and `works/pr-*/`. Proof files for separate run attempts are intentionally not part of the exact-redelivery equality check, because distinct recorder attempts may legitimately create distinct proof paths.

## Failure handling

- A missing request, missing second request for ambiguity, wrong workflow path, absent records ref, unavailable check run, or incomplete redelivery is a failure; the script does not replace it with a success-shaped result.
- A second-identity refusal must be resolved by changing the active `gh` account, not by bypassing the check.
- Existing sandbox pull requests and issues are not enumerated, reopened, merged, tagged, or published. Each run writes only its generated branches, pull requests, comments, reviews, lifecycle transitions, and evidence files.
