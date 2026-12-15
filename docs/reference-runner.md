# Reference runner

> **0.4.0.** The reference runner ships in 0.4.0. The live real-sandbox careful-lane proof remains pending under L-0061 decision 4 and is not claimed as observed.

The reference runner runs one work item at a time or several items in parallel. It uses the same work, assignment and result records as the core product.

## Where it runs

The runner runs in its own worktree under `.tenet/runs/`. It does not check out or edit a person's existing checkout. It does not commit, push or open a pull request unless the settled runner flow requests those actions.

The runner uses the user's `git` and `gh` command-line tools for Git and GitHub operations. Agent hosts make their own network calls. The runner does not read or store credentials.

## Commands

The settled 0.1.0 command shape is:

~~~text
tenet-runner start <work>...
tenet-runner start --new --title <title> --type <type> --work-type <work-type>
tenet-runner status <work>...
tenet-runner stop <work> [--release-uncertain]
tenet-runner doctor [--qualify <adapter>]
~~~

Useful `start` options are `--adapter`, `--until approval|pull-request|done`, `--wait-minutes`, `--parallel`, `--allow-untested` and `--keep-transcripts`. Start also accepts `--new --title <title> --type <type> --work-type <work-type> [--lane quick|careful|deep] [--base <branch>]`.

`start` ends in `reached`, `waiting-human`, `waiting-ci`, `escalated`, `stopped`, `failed` or `refused`.

Use `--json` for the standard result envelope and `--cwd <path>` to run the command in another checkout.

## Adapters

An adapter reports whether it is headless, returns structured output and usage, restricts paths or network access, isolates tools and supports cancellation.

The settled 0.1.0 choices include:

- `command`: runs a configured executable and argument array;
- `claude-code`: uses Claude Code;
- `copilot-cli`: uses GitHub Copilot CLI.

An explicit `--adapter` or configured `default_adapter` does not fall back. An untested host version needs `--allow-untested`.

## Work trees and leases

The runner keeps work, station, step, attempt, assignment digest, lease generation, process identity, expected revision and receipts outside the worktree. It renews leases and rechecks authority before accepting results, pushing or updating a pull request.

Another runner may take over only after the lease expires and the recorded process is confirmed absent or reused on the same host. A live, uncertain or inaccessible process keeps the work locked.

When process identity is uncertain, `stop <work> --release-uncertain` records a person's confirmation that the old process is gone. It is a separate human confirmation, not an automatic takeover.

## Results and records

The runner submits outputs through `tenet result` and keeps accepted output only. It uses `run.started` and `run.ended` records. By default it keeps only allowlisted structured diagnostics: exit code, terminal state, duration, usage, cost, error class and changed files.

`run.started` records the runner, adapter and card in the actor chain, plus adapter host/version and platform information. `run.ended` records terminal state, usage, cost and subrun summaries; it does not carry `actor_chain`. An unavailable host version is `\"unknown\"`; a configured cost cap is recorded as `declared` or `unenforced`, and no configured cap is represented as `null`.

`--keep-transcripts` or `transcripts: keep` is opt-in. Raw host output is written locally under `.tenet/runs/<work>/logs/` and masked before writing for environment variable names containing `TOKEN`, `KEY`, `SECRET` or `PASSWORD`. It can still contain secrets the runner cannot recognize. Retention is 14 days, and tracked or live-uncertain transcript paths are refused or preserved as governed by the runner.

Missing signing material, evidence loss and stale deliveries are handled by the recorder, not by the runner itself.

## Limitations

- The runner does not call a model itself.
- The runner does not produce evidence; CI and the recorder produce evidence.
- The runner has no daemon or scheduler.
- Real-sandbox runner and host evidence remains pending until CP-0055 is proved.
