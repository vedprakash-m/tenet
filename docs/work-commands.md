# Work commands

> **0.4.0.** These commands manage the shipped CP-0020 work lifecycle. The live real-sandbox careful-lane proof remains pending.

Tenet work commands manage a work item and append structured effects to its event history. Mutation commands return the work ID and the next action or conflict. Before changing a work item, Tenet validates the work and authority.

For quick pull-request work named `pr-<n>`, every work mutation refuses locally with `TN-USAGE-WORK` except `record --run`, `status`, `next` and `inspect`. Use the pull request itself for work mutations. `decide` prints the Forge reply to post on the pull request.

## `tenet next`

~~~text
tenet next [--work <work>]
~~~

Shows the next actions for a work item. With no `--work`, Tenet resolves the current work from local context. This command is read-only.

## `tenet assign`

~~~text
tenet assign --step <step> [--work <work>] [--attempt <n>]
~~~

Creates or reads the assignment for one step of a work item. Use the step name from `tenet next`; `--attempt` selects a specific attempt after recovery or retry.

## `tenet status`

~~~text
tenet status [--work <work>]
~~~

Shows current work state, requests, leases and conflicts. This command is read-only.

## `tenet move`

~~~text
tenet move --work <work> --to <station|status> [--reason <text>]
~~~

Moves a work item to a station or holding status and records the reason. A local move refuses a Forge-owned edge while the work has a pull request.

## `tenet result`

~~~text
tenet result <result-file> [--work <work>]
~~~

Accepts a step result file and appends its proposed events. The result must belong to the current take and fence.

## `tenet decide`

~~~text
tenet decide <request-id> --option <option> [--work <work>] [--reason <text>]
~~~

Answers a locally provable work decision. Otherwise Tenet refuses and prints the Forge reply to use instead.

## `tenet escalate`

~~~text
tenet escalate --reason <text> [--work <work>] [--trigger <event>]
~~~

Blocks a work item and opens a decision request. The result includes the report and exact next decision.

## `tenet resume`

~~~text
tenet resume [--work <work>]
~~~

Finishes partly appended local effects and reports the remaining effect and next action. It reconciles stored effects; it does not launch a host or write to the Forge.

## `tenet lease`

~~~text
tenet lease [--work <work>] [--paths <paths...>] [--minutes <n>]
~~~

Takes or renews an advisory lease on selected work paths.

## `tenet release`

~~~text
tenet release <lease-id> [--work <work>]
~~~

Releases an advisory lease.

## `tenet record`

~~~text
tenet record [--work <work>] (--pin-tests | --run <file>)
~~~

Records an independent test pin or a run event.

## `tenet inspect`

~~~text
tenet inspect [--work <work>]
~~~

Inspects work events, decisions, leases, runs and independent pins. This command is read-only.

## `tenet resolve`

~~~text
tenet resolve --keep <event-id> [--work <work>] [--reason <text>]
~~~

Requests Forge resolution of an event conflict.

## `tenet close`

~~~text
tenet close [--work <work>] [--cancel | --supersede <work>] [--reason <text>]
~~~

Computes and closes a work endpoint. Use `--cancel` or `--supersede <work>`.

## `tenet new`

~~~text
tenet new --title <text> --type <type> --work-type <type> [--lane <lane>] [--base <branch>] [--parent <work>]
~~~

Creates a work packet and branch.

## `tenet task`

~~~text
tenet task done <task-id> [--work <work>]
~~~

Completes a work task under the selected work.

## `tenet skill`

~~~text
tenet skill list [--host <host>]
~~~

Lists kit and project skills used by host bindings.

## Result shape

Mutations use the work command envelope:

~~~text
{ work, events, next }
~~~
