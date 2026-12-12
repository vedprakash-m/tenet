# Reference runner

> **Draft.** CP-0055 is settled in the specifications, but the reference runner package is not built yet. Do not treat this page as a shipped command reference.

The reference runner runs one work item at a time or several items in parallel. It uses the same work, assignment and result records as the core product.

## Where it runs

The runner runs in its own worktree under `.tenet/runs/`. It does not check out or edit a person's existing checkout. It does not commit, push or open a pull request unless the settled runner flow requests those actions.

The runner uses the user's `git` and `gh` command-line tools for Git and GitHub operations. Agent hosts make their own network calls. The runner does not read or store credentials.

## Commands

The settled 0.1.0 command shape is:

~~~text
tenet-runner start <work>...
tenet-runner start --new --title <title> --type <work-type>
tenet-runner status <work>...
tenet-runner stop <work>
tenet-runner doctor
~~~

Useful `start` options are `--adapter`, `--until approval|pull-request|done`, `--wait-minutes`, `--parallel`, `--allow-untested` and `--keep-transcripts`.

`start` ends in `reached`, `waiting-human`, `waiting-ci`, `escalated`, `stopped`, `failed` or `refused`.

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

## Results and records

The runner submits outputs through `tenet result` and keeps accepted output only. It uses `run.started` and `run.ended` records, and may keep allowlisted local logs with `--keep-transcripts`.

Missing signing material, evidence loss and stale deliveries are handled by the recorder, not by the runner itself.

## Limitations

- The runner does not call a model itself.
- The runner does not produce evidence; CI and the recorder produce evidence.
- The runner has no daemon or scheduler.
- Real-sandbox runner and host evidence remains pending until CP-0055 is proved.
