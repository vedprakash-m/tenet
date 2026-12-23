# Work commands

> **0.4.0.** This page describes the shipped CP-0020 work commands. The live real-sandbox careful-lane proof remains pending under L-0061 decision 4.

Tenet work commands manage a work item and append structured effects to its event history. Mutation commands return the work ID and the next action or conflict. Before changing a work item, Tenet validates the work and authority.

For quick pull-request work named `pr-<n>`, every work command refuses locally with `TN-USAGE-WORK` before a local write except `record --run`, `status`, `next` and `inspect`. Use the pull request itself for work mutations. `decide` prints the forge reply to post on the pull request.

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
