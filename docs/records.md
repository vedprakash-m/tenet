# Tenet records

> **Records ref exists.** [PR 224](https://github.com/vedprakash-m/tenet/pull/224) merged the publication workflow. It runs after successful CI on `main`. The remote `refs/tenet/records` ref exists. Having that ref does not prove every merged change has a verified outcome. [PR 242](https://github.com/vedprakash-m/tenet/pull/242) merged the records-only reconstruction tool.

The records ref keeps the evidence and activity that can be read without going through the pull-request UI. It is a Git ref, not a branch. A clone does not receive it unless the remote has it and the clone fetches it.

## What the ref holds

The recorder stores proof records under `proof/`:

- `proof/<work>/<evaluation-id>/<run-id>-<attempt>.json` contains a proof card.
- `proof/<work>/<evaluation-id>/<run-id>-<attempt>-card.md` contains the full card when a card is too large for a GitHub check summary.
- `proof/<work>/latest` names the latest run.
- `proof/<work>/<evaluation-id>/<run-id>-<attempt>-decision-<key>.json` keeps a later evaluation beside the earlier one when an answer changes the card.

The ref also stores:

- `rules/<month>.jsonl` for rule and mode outcomes;
- `health/observations/<month>.jsonl` for health observations;
- decision requests and presentations;
- work events and forge observations;
- proof and overflow-card paths used to reconstruct a result.

These are immutable files once a record key is written. The recorder retries a changed records tip before appending. It uses a force-with-lease push, not a blind force push.

Pull-request reviews are tracked by source ID. An edit or withdrawal is kept as an observation; it stops an earlier approval from that same review from counting. Another review remains independent.

Visual evidence can be recorded as an `attestation` with `method: visual-runtime` and `payload.artifacts` entries containing `kind` (`screenshot`, `recording` or `trace`), `path` and `digest`. Tenet checks the exact file bytes against that digest when a work result proposes the evidence. Paths stay inside the repository; Tenet does not fetch the artifact. The limit is 200 artifacts and 50 MiB per file.

## Intake request records

`intake.disposition` project events record a request outcome before or independently of work creation; they do not mutate a work stream. The request ID is `sha256:` plus the SHA-256 digest of the RFC 8785 object `{repository, source}`. Use the canonical repository identity and a stable, nonsecret source reference, not the request text. Without a forge identity, use the work repository's configured identity; without either, Tenet refuses to record.

The payload has `request`, `source`, `disposition` and `reason`; any work or resolution fields must match the disposition:

| Disposition | Required |
|---|---|
| `admitted` | One newly created work ID (`work`) and its `work.created` event ID (`work_created_event`); no other work item may be admitted for the request. |
| `linked` | One existing work ID (`work`). |
| `deferred` | A `review_after` time in UTC. |
| `rejected` | Only a reason. |
| `already-resolved` | An existing work ID (`work`) or a nonsecret resolution reference (`resolution`). |

The reason must be non-empty single-line text, at most 256 characters, with no credentials or copied request body. No other fields are allowed for a disposition. Event IDs, predecessors, actor and UTC time follow the common event format; files are under `<records>/intake/<request digest without prefix>/events/<event id>.json`.

Redelivery of the same canonical event adds nothing. A different disposition names the event it supersedes in `prev`. Competing live heads show a conflict and no effective disposition until an authorized entry names every conflicting head. Admission is pending until its referenced creation exists and names the same request; `tenet new --request <request-id>` retries that pending creation rather than making a duplicate. A disposition does not authorize merge or reassign work already in flight.

Only a disposition on the default branch counts. Until then, a draft is shown beside the effective value; if the default branch cannot be determined, Tenet says so and shows no value. If the same source is recorded under another request identity, for example after a repository rename, Tenet warns instead of showing it as unrecorded.

~~~sh
tenet intake --source issue:123 --disposition deferred --reason "Review next week" --review-after 2026-12-31T12:00:00Z
tenet intake --source issue:123 --show --json
~~~

<!-- needs GPT --> The readiness writer supplies a signed test-run list at `refs/tenet/evidence/<subject.digest>/test-runs-<YYYYMMDD>T<hhmmss>Z.json`; its payload names the repository, window, completeness and runs (`run_id`, `attempt`, `commit`, `started_at`, `completed_at`, `result`). The receipt's `result: "pass"` means the list was made, not that every run passed. The reader accepts only the newest file not later than now; if it does not verify or names another repository, the area stays unknown instead of falling back to an older list.

The assure holdout writer supplies a signed observation at `refs/tenet/evidence/<subject.digest>/external-holdout-<check-run-id>.json`. Its binding names the repository, tested commit, policy digest and check; the observation names completion, pass, `isolation: "declared"`, the check run ID and the App ID. A later completed check gets its own immutable file; a result changed on GitHub under the same check ID does not replace the record. Rerunning the Tenet recorder workflow with the same bundle can pick up a later check.

## Who did what

Together with the close of a merged change, verified or not, the recorder writes one file, `attribution/<integration commit>.json` on the records ref, which never changes afterwards, in every project; there is no setting to turn it off. It says who selected, authored, reviewed, authorized and released the change, by kind only: `agent`, `person` (an owner account acted, not proof of a human) or `null` for unknown. Tenet cannot tell an owner from an agent using that account. Selection is always unknown today. It also holds the work id and type, the agent card digest and whether the change was edited after its result. No account or person name is stored. A missing file means unknown. `tenet board` counts the outcomes it shows by author kind when at least one of them has this information.

Projects can opt into continuing promises by declaring a `claim.stated` claim with `lifetime: continuing` and `x-proving-cases`. A verified close keeps its promotion in `x-continuing-promises`. Only `verifier` may admit later promise observations; their source and UTC time are retained under `promises/<work>/observations/`. Owner decisions `replace-promise` and `retire-promise` apply to the promoted ID; replacement needs fresh passing evidence for every proving case.

A verifier assignment can propose `evidence.recorded` with `kind: x-promise-observation`, `x-promise`, `x-kind`, `x-source` and `x-observed-at`; `x-id` is optional. The work command keeps that event in the packet. A host that supplies a records store also keeps the observation in the records ref; the CLI does not make a new network call.

## Answers given on GitHub

`tenet inspect --work pr-7` does not show answers given on GitHub. It reads local work events, decisions, leases, runs and pins. For answers given on a pull request, fetch the records ref, then list its observations and the decisions:

~~~sh
git fetch --no-tags origin refs/tenet/records:refs/tenet/records
git ls-tree -r --name-only refs/tenet/records -- decisions/ observations/pr-7/
~~~

Replace `7` with your pull-request number. `observations/pr-7/<key>.json` keeps the observation and its findings, even when the answer was not accepted. Filed answers are `decisions/<key>.json`; requests and presentations are under `decisions/requests/` and `decisions/presentations/`. When a filed decision is written for an observation, they share the same `<key>`. A path in the list is a Git ref path; read it with `git show`. For example, if `decisions/` listed `decisions/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.json`:

~~~sh
git show refs/tenet/records:decisions/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.json
~~~

An empty listing is not proof that nobody answered; it can mean no answer was recorded. Tenet does not fetch the remote for `tenet inspect`.

## Fetch and read the ref

Fetch only when you want network data:

~~~sh
git fetch --no-tags origin refs/tenet/records:refs/tenet/records
~~~

`tenet next` and `tenet record --pin-tests` read the Owner's approval of a definition from this local copy, so fetch it again after they answer. The copy is not signed: a process that can write this ref on your machine can fake an approval, as it can a local event.

Read the fetched tip:

~~~sh
git rev-parse refs/tenet/records^{commit}
~~~

Read one file:

~~~sh
git show refs/tenet/records:proof/main/latest
~~~

Replace `proof/main/latest` with the path you need. The ref uses Git paths, so no `.git` or local checkout copy is part of the record address.

## `tenet board --fetch`

`tenet board --fetch` fetches `refs/tenet/records` from `origin`, then reads records for the board. It also compares the records tip the fetch was based on with the local ref tip.

If the tips drift between fetch and read, Tenet reports `TN-RECORD-TIP`. Run the command again after concurrent recorder runs finish:

~~~sh
tenet board --fetch
~~~

Without `--fetch`, the board reads the local ref and specification state. The network fetch is opt-in.

## MCP

The MCP server does not fetch the records ref. It reads the local ref if the caller has one.

- `tenet_next` checks `refs/tenet/records` and uses it to determine the next work action.
- `tenet_status` reports policy level and specification state, plus an optional work state. It does not fetch records.

A host can fetch the ref before starting MCP, use the local ref after `tenet board --fetch`, or pass a pinned snapshot. MCP itself has no approved fetch operation today.

`tenet_reconstruct`, added by [PR 242](https://github.com/vedprakash-m/tenet/pull/242), answers from the local records ref only:

- whether an accepted decision authorizes the pull request;
- whether the exact-head checks passed, failed or are unknown;
- whether work may proceed;
- which records fields are unknown and who can resolve them.

`tenet_reconstruct` does not fetch the remote and does not guess a missing result. It reads the pull-request work ID, proof, accepted decision and request records from the pinned local tip.

## Publication status

A separate `workflow_run` job (`.github/workflows/tenet.yml`, from PR 224) runs after successful CI on `main` in this repository. It:

- check out the repository's default branch;
- publish records for the completed default-branch CI run;
- build the protected recorder;
- run `tenet verify --record`;
- need `contents: write` to update the ref;
- read Actions data with `actions: read`;
- read pull-request data with `pull-requests: read`;
- fail the job if the record can't be kept (`TN-RECORD-NOT-KEPT`, exit 1). The merge itself stays complete; the missing record can be rerun or backfilled.

The CI workflow also produces and uploads a Tenet verification bundle for Ubuntu runs on `main` and same-repository pull-request heads.

This is not a new branch. It does not publish pull-request heads or rerun code from a pull request.

A fresh clone starts without the records ref until it fetches it. Tenet can still read board and specification data already in the repository. Publication does not rebuild old pull-request proof or decisions; backfill needs a separate decision.
