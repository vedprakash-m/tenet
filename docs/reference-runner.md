# Reference runner

> **0.4.0.** The reference runner ships in 0.4.0. The live real-sandbox careful-lane proof remains pending under L-0061 decision 4 and is not claimed as observed.

The reference runner runs one work item at a time or several items in parallel. It uses the same work, assignment and result records as the core product.

## Where it runs

The runner runs in its own worktree under `.tenet/runs/`. It does not check out or edit a person's existing checkout. It commits, pushes and opens or updates a pull request only when the settled runner flow requests those actions.

The runner uses the user's `git` and `gh` command-line tools for Git and GitHub operations. Agent hosts make their own network calls. The runner does not read or store credentials.

## Commands

```text
tenet-runner start <work>... [options]
tenet-runner start --new --title <title> --type <type> --work-type <work-type> [options]
tenet-runner status <work>...
tenet-runner stop <work> [--release-uncertain]
tenet-runner doctor [--qualify <adapter>]
tenet-runner --help
tenet-runner --version
```

`start` accepts aliases, work IDs and `pr-<number>` selectors for pull-request quick work. A new work item requires `--new`; existing work must not include it.

| Option | Allowed value | Meaning |
|---|---|---|
| `--adapter` | `claude-code`, `copilot-cli`, `command` | Select one adapter. There is no fallback. |
| `--until` | `approval`, `pull-request`, `done` | Stop at that settled point. Default: `done`. |
| `--wait-minutes` | zero or a positive integer | Wait at a person gate. Default: `0`. CI waiting uses `limits.ci_wait_minutes`. |
| `--parallel` | positive integer | Number of work items to run at once. Default: `1`. |
| `--allow-untested` | no value | Permit an installed named host whose exact version/platform is absent from `tested.json`. |
| `--keep-transcripts` | no value | Keep the runner's masked local host output under `.tenet/runs/`. |
| `--new` | no value | Create a work item instead of selecting one. |
| `--title` | non-empty text | Required with `--new`. |
| `--type` | non-empty text | Required with `--new`. The work command validates the project-specific value. |
| `--work-type` | non-empty text | Required with `--new`. The work command validates the project-specific value. |
| `--lane` | `quick`, `careful`, `deep` | New-work lane. Omit it to use the work command default. |
| `--base` | branch name | New-work base. Omit it to use the repository default branch. |
| `--json` | no value | Emit the standard JSON envelope. |
| `--cwd` | path | Use another checkout without changing the process directory. |
| `--release-uncertain` | no value | With `stop <work>`, record the person's confirmation that the old process is gone. |
| `--qualify` | `claude-code`, `copilot-cli` | With `doctor`, run the named host qualification fixture and write a candidate record. |

Without `--json`, commands write human-readable facts to stderr. With `--json`, stdout emits:

```json
{"ok":false,"command":"tenet-runner start","version":"0.4.0","result":{"works":[]},"errors":[{"code":"TN-USAGE-WORK","severity":"error","rule":null,"file":null,"line":null,"message":"...","fix":"..."}]}
```

`start` ends each work in `reached`, `waiting-human`, `waiting-ci`, `escalated`, `stopped`, `failed` or `refused`.

## Careful work and the pull-request target

Use the [careful work commands](work-commands.md#careful-work-from-intake-to-a-draft-pull-request) to create a packet, move it from `intake` to `define`, assign `shape`, and publish its branch to the origin. Run the following from `main`, not from the work branch: the runner creates its own worktree.

This proof used a packed 0.4.0 core and runner, a local bare `origin`, and a command adapter configured in `.tenet/runner.yaml`. The host was a fixture; it was not started. These commands were run:

```sh
tenet-runner --json start CP-0001 --adapter command --until approval
tenet-runner --json status CP-0001
tenet-runner --json start CP-0001 --adapter command --until pull-request
```

The first start exited `4` with `TN-RUNNER-CONFIG`: `.tenet/runs/CP-0001/assignments/define-shape-1.json: the core changed a non-packet path without a validated output receipt.` The status command then returned `phase: not-running` and `No local reservation exists.` The second start, for the pull-request target, also exited `4`; it returned `TN-WORK-STALE`: `Assignment fence 01MAG95CJF4C5A1YX2YS0PW4JX is no longer current.` The runner did not open a pull request; these are observed failures, not a claim that the careful lane completes.

At intake on `origin/main`, `tenet next` returns `run-loop` with no command. The manual move to `define` shown in the work guide is a workaround for that observation; it does not bypass definition approval. Packed local core and runner fixes both named that move, and fresh runner starts at intake moved the packet to `define` automatically. The packed runner fix still refused at the same assignment-path boundary with `TN-RUNNER-CONFIG`; the host was not started. The manual GitHub draft command in that guide is separate from the runner and does not establish that approval.

## Configuration

Runner configuration is `.tenet/runner.yaml` in the main checkout's `.tenet/` directory. It must not be tracked by Git. Unknown keys and values are refused before a reservation or host is changed.

```yaml
schema_version: 1
default_adapter: command
adapters:
  command:
    argv:
      - node
      - path/to/host.mjs
      - "{card}"
      - "{skill}"
      - "{assignment}"
limits:
  timeout_minutes: 30
  ci_wait_minutes: 60
  # usd_per_step: 2.50
allow_unenforced_usd: false
transcripts: drop
```

| Key | Allowed value | Default |
|---|---|---|
| `schema_version` | integer `1` | Required |
| `default_adapter` | `claude-code`, `copilot-cli`, `command` | unset; discovery may select a tested named host |
| `adapters.claude-code.executable` | non-empty string | `claude` |
| `adapters.copilot-cli.executable` | non-empty string | `copilot` |
| `adapters.command.argv` | non-empty array of non-empty strings | unset |
| `limits.timeout_minutes` | integer from `1` to `240` | `30` |
| `limits.ci_wait_minutes` | integer from `1` to `1440` | `60` |
| `limits.usd_per_step` | positive number | unset |
| `allow_unenforced_usd` | `true` or `false` | `false` |
| `transcripts` | `drop` or `keep` | `drop` |

The command adapter substitutes `{card}`, `{skill}` and `{assignment}` literally in its argument array. A configured `usd_per_step` is refused for an adapter that cannot enforce it unless `allow_unenforced_usd: true`.

## Adapters

An adapter reports whether it is headless, returns structured output and usage, restricts paths or network access, isolates tools and supports cancellation.

The settled 0.1.0 choices are:

- `command`: runs a configured executable and argument array; it is development-only and cannot be promoted as a named host;
- `claude-code`: uses Claude Code;
- `copilot-cli`: uses GitHub Copilot CLI.

An explicit `--adapter` or configured `default_adapter` never falls back. An exact untested named-host version/platform needs `--allow-untested`.

`doctor` reports installed hosts and their qualification state without `--json`. On a machine that has a supported named host, qualify it with:

```sh
tenet-runner doctor --qualify copilot-cli
# or
tenet-runner doctor --qualify claude-code
```

The candidate is written under `.tenet/runner/qualify/`. It becomes tested only after a reviewed pull request copies it into `runner/adapters/<name>/tested.json`.

The command adapter reports `qualification: none`. It has no `tested.json` record and `doctor --qualify command` is intentionally refused; no Owner-machine command can qualify it under the current specification. Its Windows execution remains covered by the runner's three-platform fake-host tests.

## Worktrees and leases

The runner keeps work, station, step, attempt, assignment digest, lease generation, process identity, expected revision and receipts outside the worktree. It renews leases and rechecks authority before accepting results, pushing or updating a pull request.

Another runner may take over only after the recorded process is confirmed absent or reused on the same host. A live, uncertain or inaccessible process keeps the work locked.

When process identity is uncertain, `stop <work> --release-uncertain` records a person's confirmation that the old process is gone. It is a separate human confirmation, not an automatic takeover.

A refusal made before a host starts does not replace the prior reservation: its phase, attempt and stop state remain unchanged.

## Results and records

The runner submits outputs through `tenet result` and keeps accepted output only. It uses `run.started` and `run.ended` records. By default it keeps only allowlisted structured diagnostics: exit code, terminal state, duration, usage, cost, error class and changed files.

`run.started` records the runner, adapter and card in the actor chain, plus adapter host/version and platform information. `run.ended` records terminal state, usage, cost and subrun summaries; it does not carry `actor_chain`. An unavailable host version is `"unknown"`; a configured cost cap is recorded as `declared` or `unenforced`, and no configured cap is represented as `null`.

`--keep-transcripts` or `transcripts: keep` is opt-in. Raw host output is written locally under `.tenet/runs/<work>/logs/` and masked before writing for environment variable names containing `TOKEN`, `KEY`, `SECRET` or `PASSWORD`. It can still contain secrets the runner cannot recognize. Retention is 14 days, and tracked or live-uncertain transcript paths are refused or preserved as governed by the runner.

Missing signing material, evidence loss and stale deliveries are handled by the recorder, not by the runner itself.

## Limitations

- The runner does not call a model itself.
- The runner does not produce evidence; CI and the recorder produce evidence.
- The runner has no daemon or scheduler.
- The live real-sandbox careful-lane proof remains pending (L-0061 decision 4).
