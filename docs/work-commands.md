# Work commands

> **0.4.7.** This page describes the work commands and how a careful change was tried with them. The packed core and runner report `0.4.7`; no live real-sandbox careful-lane proof is claimed.

> [Careful changes are an early preview: they have not run on a live project yet.](reference-runner.md#careful-work-and-the-pull-request-target)

Tenet work commands manage a work item and add structured effects to its event history. Mutation commands return the work ID and the next action or conflict. Before changing a work item, Tenet checks the work and authority.

For quick pull-request work named `pr-<n>`, every work command refuses locally with `TN-USAGE-WORK` before a local write except `record --run`, `status`, `next` and `inspect`. Use the pull request itself for work mutations. `decide` prints the forge reply to post on the pull request.

## Intake requests

Use `tenet new --request <request-id>` when creating work from an intake request. The request record is separate from the work event stream: it can record an outcome even when no work is created. An admission is pending until its referenced `work.created` event exists and names the same request; retry resumes that creation instead of duplicating it. Only one work item can be admitted for a request.

See [intake request records](records.md#intake-request-records) for dispositions, the default-branch rule and conflicts. A disposition does not authorize merge or reassign work already in flight.

## Careful work: from intake to a draft pull request

The following commands were run against an empty Git repository with packed core and runner from the combined careful-lane branch. The scratch used a local bare `origin` and a fixture `gh`; it did not open a live GitHub pull request. The work item is `CP-0001`; use the alias and branch returned by `new` in your own project.

Start from a clean checkout of the project with Tenet set up. Create careful work:

```sh
tenet --json new --title 'Add greeting helper' --type feature --work-type feature --lane careful --base main
tenet --json next --work CP-0001
tenet --json status --work CP-0001
```

`new` returned alias `CP-0001`, station `intake`, branch `tenet/CP-0001-add-greeting-helper`, and next action `move` with command `tenet move --work CP-0001 --to define`. It checked out the branch. `next` and `status` showed that same move; `status` had no requests, leases or conflicts. Intake has no assignment:

```sh
tenet --json assign --work CP-0001 --step intake
tenet --json move --work CP-0001 --to define
tenet --json next --work CP-0001
tenet --json assign --work CP-0001 --step shape
```

The intake assignment exited `2` with `TN-USAGE-WORK`: `Station intake has no loop to assign.` Its fix read `Run tenet move --to define, then tenet assign --step shape (shape, review, tests).` The explicit move succeeded; `next` then returned `tenet assign --step shape --work CP-0001`. The shape assignment succeeded, returned card `shaper`, and allowed `tenet/packets/CP-0001-add-greeting-helper/**`. Moving to `define` does not approve the definition.

Before running the reference runner, commit the packet on its branch and return to `main`:

```sh
git add tenet/packets/CP-0001-add-greeting-helper
git commit -qm 'add careful packet'
git push origin tenet/CP-0001-add-greeting-helper
git switch main
```

The local bare origin accepted that push. For the packed-runner result, see [Careful work and the pull-request target](reference-runner.md#careful-work-and-the-pull-request-target).

Run the core work commands above from the work branch. The runner can select the alias from `main`.

If you need to open a draft manually on a GitHub remote, use the GitHub CLI with an authenticated account and a branch pushed to that remote:

```sh
gh pr create --draft --base main --head tenet/CP-0001-add-greeting-helper --title 'Add greeting helper' --body 'Careful fixture'
```

The fixture `gh` returned `https://github.com/fixture/careful/pull/1`; it was not a live GitHub pull request. A draft is not proof that the careful definition or tests were approved.

## `tenet next`

~~~text
tenet next [--work <work>]
~~~

Shows the next actions for a work item. With no `--work` value, Tenet resolves the current work from local context. This command is read-only.

Careful and deep work created at `intake` first names `tenet move --work <work> --to define`. At `define`, `tenet next` names `shape`, the first agent step.

## `tenet assign`

~~~text
tenet assign --step <step> [--work <work>] [--attempt <n>]
~~~

Creates or reads the assignment for one step of a work item. Use the step name from `tenet next`. `--attempt` selects a specific attempt after recovery or retry.

At `intake`, there is no assignment step. `tenet next` names `tenet move --work <work> --to define`; the reference runner makes that move itself. At `define`, the careful and deep agent steps are `shape`, `review` and `tests`; `shape` is first. After the pinned tests are shown to fail without the change, `tenet next` names `tenet move --work <work> --to build`.

## `tenet status`

~~~text
tenet status [--work <work>] [--reviews]
~~~

Shows current work state, requests, leases and conflicts. This command is read-only.

The status view uses:

~~~text
{ works: [{ work, phase, attempt, step, recovery_action, lease, stop_state }] }
~~~

`--reviews` shows the review queue instead: work waiting on a person (status `waiting-owner`, blocked on an escalation, or at a review station), oldest first, with its age in days. Areas come from the files the local work branch changes; a work item with no local branch has no area. An area with a `wip` limit is marked when more items wait than the limit. The queue reports; it stops nothing.

## `tenet move`

~~~text
tenet move --work <work> --to <station|status> [--reason <text>]
~~~

Moves a work item to a station or holding status. A local move refuses a forge-owned edge while the work has a pull request. Move events and the reason are recorded for replay.

If a move is illegal, the finding lists the legal stations and holding statuses for the current work.

## `tenet result`

~~~text
tenet result <result-file> [--work <work>]
~~~

Accepts a step result file and appends its proposed events. The result must belong to the current take and fence. Repeated delivery is duplicate-safe for the same work and attempt.

## `tenet decide`

~~~text
tenet decide <request-id> --option <option> [--work <work>] [--reason <text>]
~~~

Answers a locally provable work decision. Tenet accepts a decision only when CI and the pinned policy allow local proof. Otherwise it refuses and prints the forge reply to use instead.

## `tenet escalate`

~~~text
tenet escalate --reason <text> [--work <work>] [--trigger <event>]
~~~

Blocks a work item and opens a decision request. Use it for an unresolved conflict or for a repeated failure threshold. The result includes the report and the exact next decision.

## `tenet resume`

~~~text
tenet resume [--work <work>]
~~~

Finishes partly appended local effects and reports any remaining effect plus its next action. Resume reconciles stored effects; it does not launch a host, push a branch or write to the forge.

## Result shape

Mutations use the work command envelope:

~~~text
{ work, events, next }
~~~

Read and replay it as the work's current state plus the next action. If an effect is stale or incomplete, the command reports it instead of guessing.
