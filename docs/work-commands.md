# Work commands

> **0.4.0.** This page describes the shipped CP-0020 work commands. The live real-sandbox careful-lane proof remains pending under L-0061 decision 4.

Tenet work commands manage a work item and append structured effects to its event history. Mutation commands return the work ID and the next action or conflict. Before changing a work item, Tenet validates the work and authority.

For quick pull-request work named `pr-<n>`, every work command refuses locally with `TN-USAGE-WORK` before a local write except `record --run`, `status`, `next` and `inspect`. Use the pull request itself for work mutations. `decide` prints the forge reply to post on the pull request.

## Careful work: from intake to a draft pull request

The following commands were run against an empty Git repository with the packed 0.4.0 core and runner and a local bare `origin`. The work item is `CP-0001`; use the alias and branch returned by `new` in your own project. The local bare origin is not GitHub, so this proof does not claim that a live pull request was opened.

Start from a clean checkout of the project with Tenet set up. Create careful work:

```sh
tenet --json new --title 'Add greeting helper' --type feature --work-type feature --lane careful --base main
tenet --json next --work CP-0001
tenet --json status --work CP-0001
```

`new` returned alias `CP-0001`, station `intake`, and branch `tenet/CP-0001-add-greeting-helper`; it checked out that branch. `next` returned `run-loop` with `command: null`. `status` showed the same next action and no requests, leases or conflicts. Intake has no assignment:

```sh
tenet --json assign --work CP-0001 --step intake
tenet --json move --work CP-0001 --to define
tenet --json next --work CP-0001
tenet --json assign --work CP-0001 --step shape
```

The intake assignment exited `2` with `TN-USAGE-WORK`: `Station intake has no loop to assign.` The explicit move succeeded, and `next` then returned `tenet assign --step shape --work CP-0001`. The shape assignment succeeded, returned card `shaper`, and allowed `tenet/packets/CP-0001-add-greeting-helper/**`. The move is a manual workaround for intake; it does not approve the definition.

The same commands were rerun against a packed local core fix that was not yet on `origin/main`. At intake, `next` then returned action `move` and command `tenet move --work CP-0001 --to define`. The intake assignment still exited `2`, but its fix now read `Move to define, then choose an agent step: shape, review, tests.` An illegal move to `shape` exited `4` with `TN-WORK-EDGE` and listed `define, blocked, waiting-owner, parked, cancelled, superseded`. The legal move and shape assignment still succeeded.

A separate packed local fix returned `CP-0002` when `origin` already had a `CP-0001` work branch; the `origin/main` package reused `CP-0001` in that scratch setup. Use the alias returned by `new` rather than assuming the next number.

Before running the reference runner, commit the packet on its branch and return to `main`:

```sh
git add tenet/packets/CP-0001-add-greeting-helper
git commit -qm 'add careful packet'
git push origin tenet/CP-0001-add-greeting-helper
git switch main
```

The local bare origin accepted that push. For the next step and the packed-runner result, see [Careful work and the pull-request target](reference-runner.md#careful-work-and-the-pull-request-target). The packed runner did not reach a pull request in this proof; it failed before the host started.

Run the work commands above from the work branch. After switching to `main`, `tenet --json next --work CP-0001` returned `TN-USAGE-WORK`: `No packet records were found for CP-0001.` The runner can still select that alias from `main`.

If you need to open a draft manually on a GitHub remote, use the GitHub CLI with an authenticated account and a branch pushed to that remote:

```sh
gh pr create --draft --base main --head tenet/CP-0001-add-greeting-helper --title 'Add greeting helper' --body 'Careful fixture'
```

Against the local bare origin it exited `1`: `none of the git remotes configured for this repository point to a known GitHub host.` A draft is not proof that the careful definition or tests were approved. The command above is a manual fallback, not a successful live-PR result from this proof.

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

Creates or reads the assignment for one step of a work item. Use the step name from `tenet next`; `--attempt` selects a specific attempt when a work has recovered or been retried.

At `intake`, there is no assignment step. Move to `define`; its careful and deep agent steps are `shape`, `review`, and `tests`.
At `intake`, `tenet next` names `tenet move --work <work> --to define`. The first careful-lane agent step is `shape` at `define`; the reference runner makes that station move itself. There is no assignment step at `intake`.

## `tenet status`

~~~text
tenet status [--work <work>]
~~~

Shows current work state, requests, leases and conflicts. This command is read-only.

The status view uses:

~~~text
{ works: [{ work, phase, attempt, step, recovery_action, lease, stop_state }] }
~~~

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
