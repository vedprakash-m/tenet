# Reference runner

> **0.4.8.** This page describes the reference runner and how it handles careful changes. The packed core and runner report `0.4.8`; no live real-sandbox careful-lane proof is claimed.

> **Early preview:** the runner moves careful work to `define`, runs `shape` and `review`, and stops until the Owner answers the approval request on the pull request. Start it again after the approval: it runs the tests, pins them, builds, verifies and marks the pull request ready. This was tried with a stand-in forge, agent host and CI, not on a live project.

> **0.4.8 preview:** when the core define loop offers another agent step, the runner follows `shape`, `review`, and `tests` in order. It waits for the recorder or a person when approval is needed. A reviewer may return `proposed_events` or a summary with `findings`; the runner passes them to core.

The reference runner runs one work item at a time or several items together. It uses the same work, assignment and result records as the core tool.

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
tenet-runner verify --merge <full-commit> [--propose]
tenet-runner verify --pending
tenet-runner --help
tenet-runner --version
```

`start` accepts aliases, work IDs and `pr-<number>` selectors for quick pull-request work. A new work item requires `--new`; existing work must not include it.

See [the post-merge verifier example](post-merge-verifier.md) for opt-in dispatch, report-only output and a separate `--propose` invocation.

| Option | Allowed value | Meaning |
|---|---|---|
| `--adapter` | `claude-code`, `copilot-cli`, `command` | Select one adapter. There is no fallback. |
| `--until` | `approval`, `pull-request`, `done` | Stop at that settled point. Default: `done`. Careful work also stops until the Owner answers the approval request on the pull request. |
| `--wait-minutes` | zero or a positive integer | Wait at a person gate. Default: `0`. CI waiting uses `limits.ci_wait_minutes`. |
| `--parallel` | positive integer | Number of work items to run at once. Default: `1`. |
| `--allow-untested` | no value | Permit an installed named host whose exact version/platform is absent from `tested.json`. |
| `--keep-transcripts` | no value | Keep the runner's masked local host output under `.tenet/runs/`. |
| `--new` | no value | Create a work item instead of selecting one. |
| `--title` | non-empty text | Required with `--new`. |
| `--type` | non-empty text | Required with `--new`. The work command validates the project-specific value. |
| `--work-type` | non-empty text | Required with `--new`. The work command validates the project-specific value. |
| `--lane` | `quick`, `careful`, `deep` | New-work lane. Omit it to use the work command default. |
| `--base` | branch name | In 0.4.6, the base and publication target for new or existing work. An explicit value works without `origin/HEAD`; omit it to use the repository default branch. |
| `--json` | no value | Emit the standard JSON envelope. |
| `--cwd` | path | Use another checkout without changing the process directory. |
| `--release-uncertain` | no value | With `stop <work>`, record the person's confirmation that the old process is gone. |
| `--qualify` | `claude-code`, `copilot-cli` | With `doctor`, run the named host qualification fixture and write a candidate record. |
| `--state-home` | absolute path | With `verify`, use a persistent directory outside the checkout; `TENET_POST_MERGE_HOME` is the equivalent environment setting. |

Without `--json`, commands write human-readable facts to stderr. With `--json`, stdout emits:

```json
{"ok":false,"command":"tenet-runner start","version":"0.4.8","result":{"works":[]},"errors":[{"code":"TN-USAGE-WORK","severity":"error","rule":null,"file":null,"line":null,"message":"...","fix":"..."}]}
```

`start` ends each work in `reached`, `waiting-human`, `waiting-ci`, `escalated`, `stopped`, `failed` or `refused`.

## Careful work and the pull-request target

For careful work at `intake`, the runner moves to `define` and starts the `shape` step. With `--new`, it checks GitHub pull-request access before creating runner state or pushing the branch.

In 0.4.6, the runner checks the publication base for existing careful work before launching the agent. Without `origin/HEAD`, pass `--base <branch>` to `tenet-runner start`.

Use the [careful work commands](work-commands.md#careful-work-from-intake-to-a-draft-pull-request) to create and move the packet before starting the runner. Run runner commands from `main`, not from the work branch; the runner creates its own worktree. The proof used a local bare origin and a fixture `gh`, not a live GitHub remote.

The proof uses these runner commands:

```sh
tenet-runner --json start CP-0001 --adapter command --until approval
tenet-runner --json status CP-0001
tenet-runner --json start CP-0001 --adapter command --until pull-request
```

The fixture host changed the allowed definition and criteria files. The approval-target command accepted `shape` and `review` and published a fixture draft, then returned `waiting-human` with `TN-RUNNER-BUSY` and exit `1` until the recorder posted the approval request and the Owner answered it. An answer of stop or revise, an approval withdrawn later, or an edit to the approved definition keeps the tests from starting.

To answer the approval request, comment on the pull request with `/tenet approve @<code>`, `/tenet pick 1 @<code>` to stop, or `/tenet pick 2 @<code>` to revise. The request shows the code. GitHub does not let you approve a pull request you opened yourself, so use a comment. At `verify` and `assure`, the person who opened the pull request cannot approve it.

Before the approval, the pull-request target also returned `waiting-human` and exit `1`. The fixture forge created draft `#1` and left it in draft (`ready:false`); it did not mark the unapproved careful change ready. After the approval, the same command ran the tests, pinned them, built, verified and marked the draft ready.

Before it builds, Tenet runs the new tests on the code without the change, and each one must fail there. Node projects need their installed packages; Python projects need an existing environment with pytest. Tenet does not install anything or run setup commands from `tenet.yaml`; put any build step inside the test command. Python editable installs are allowed: Tenet ignores their checkout hooks and imports the baseline's flat or `src/` code instead. An installed copy of the project never stands in for that code: if your source lives in another folder, name it in pytest's `pythonpath` setting and don't install the project in editable mode. If the environment cannot be shown to fit the base, the result is inconclusive and the build does not start. The test check needs a report format other than `none`. A test for something new must load it inside the test case: a test file that cannot load proves nothing. The manual `gh pr create` command in the work guide also returned a fixture URL. No live PR or model-host approval is claimed.

## Configuration

Runner configuration is `.tenet/runner.yaml` in the main checkout's `.tenet/` directory. The optional post-merge workflow reads it from the folder in `TENET_POST_MERGE_HOME` instead. It must not be tracked by Git. Unknown keys and values are refused before a reservation or host is changed.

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

The available adapters are:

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

Before and after each agent step, the runner deletes what running the tests leaves in the work's own checkout: untracked files in `.tenet/reports/`, `.pytest_cache/`, `__pycache__/`, `.mypy_cache/` and `.ruff_cache/`. It then provides an empty `.tenet/reports/`. After each step it also deletes new files that your project's own `.gitignore` covers, such as build output in `dist/` or packages in `node_modules/`, so a later step that needs them has to create them again.

The step is refused if an agent:

- changes any other file outside its results
- changes or deletes an ignored file that was there before the step
- hands in an ignored file as its result
- hides a file with an ignore rule that it added or changed in that step. A file that only your computer's own Git settings ignore is refused too

Another runner may take over only after the recorded process is confirmed absent or reused on the same host. A live, uncertain or inaccessible process keeps the work locked.

When process identity is uncertain, `stop <work> --release-uncertain` records a person's confirmation that the old process is gone. It is a separate human confirmation, not an automatic takeover. See [If the runner says it is busy](troubleshooting.md#if-the-runner-says-it-is-busy) if it refuses to start.

A refusal made before a host starts does not replace the prior reservation: its phase, attempt and stop state remain unchanged.

After a stopped reservation, `status <work>` can show `step: null` even when the previous status showed `review`. If the recovery message still names the recorder approval request, wait for that request; the runner does not need to redispatch an accepted step.

## Results and records

The runner submits outputs through `tenet result` and keeps accepted output only. It uses `run.started` and `run.ended` records. By default it keeps only allowlisted structured diagnostics: exit code, terminal state, duration, usage, cost, error class and changed files.

For a `review` step, the runner passes host `proposed_events` to core. If the host instead returns a summary with `findings`, the runner wraps them as review evidence for the current definition and criteria.

`run.started` records the runner, adapter and card in the actor chain, plus adapter host/version and platform information. `run.ended` records terminal state, usage, cost and subrun summaries; it does not carry `actor_chain`. An unavailable host version is `"unknown"`; a configured cost cap is recorded as `declared` or `unenforced`, and no configured cap is represented as `null`.

`--keep-transcripts` or `transcripts: keep` is opt-in. Raw host output is written locally under `.tenet/runs/<work>/logs/` and masked before writing for environment variable names containing `TOKEN`, `KEY`, `SECRET` or `PASSWORD`. It can still contain secrets the runner cannot recognize. Retention is 14 days, and tracked or live-uncertain transcript paths are refused or preserved as governed by the runner.

Missing signing material, evidence loss and stale deliveries are handled by the recorder, not by the runner itself.

## Limitations

- The runner does not call a model itself.
- The runner does not produce evidence; CI and the recorder produce evidence.
- The runner has no daemon or scheduler.
- The live real-sandbox careful-lane proof remains pending (L-0061 decision 4).
