# Tenet commands

Run `tenet --help` for the command list and `tenet --version` for the installed version.

## Repository commands

| Command | Options and behavior |
|---|---|
| `tenet init` | Lists setup writes and asks for confirmation. `--yes` accepts defaults, `--local-hosts` explicitly allows supported local host edits, and `--vendor` copies the kit into the repository. `--force` can replace colliding setup files. Repeat `--host <name>` to select `claude`, `cursor`, `copilot` or `vscode` when its marker is absent. With no detected or selected host, portable skills remain under `.agents/skills/`. |
| `tenet onboard` | Reads committed files and writes an inventory and drafting assignment under `.tenet/onboard/`. `--inventory-only` is the local inspection step. `--layout one-file` and `--layout separate` override layout selection. `--refresh` requests an updated assignment. |
| `tenet onboard --card` | Checks that citations resolve, records the draft revision and lists changed files. Pass `--pr <number>` when a pull request is open. |
| `tenet bless` | Reviews and approves sections in a terminal. Use `--doc <path>` or `--section <slug>` to narrow the session. |
| `tenet check` | Reports structural, citation and integrity findings. Pass paths for a focused check or `--pack` to validate a pack. `tenet check` exits 1 with `TN-ONBOARD-REQUIRED` until a specification draft exists in an existing project. |
| `tenet fix` | Repairs mechanical specification metadata and IDs. Use `--dry-run` for a summary or `--diff` for a unified diff. Both leave files unchanged. |
| `tenet split <document> <section>` | Moves a section to a separate document, leaves a pointer and updates links. Use the section slug (for example `vision`, not `Vision`). |
| `tenet board` | Groups specification sections by file and shows open conflicts, open questions and spec debt. `--all` includes clean blessed sections. In alpha.1, `--since <rev>` filters changed board data, `--fetch` reads allowed external refs, and `--open` opens the generated view. `--durability` shows 30-day durability cohorts and gaps; the author shows as unknown where no attribution record names an agent. |
| `tenet level` | Changes the adoption level after policy authorization. The result names the previous and current level and any rule mode changes. `tenet level` without a target exits 2; pass `observe`, `protect`, `verify` or `assure`. |
| `tenet rules` | Lists rule modes or changes one rule mode after the required policy decision. |
| `tenet sign <request>` | Prints and signs a stored decision payload with OpenSSH. `<request>` is the request ID, `sha256:` and 64 hex digits (the prefix may be left off). It reads local `refs/tenet/records`, without fetching. Use `--actor <id>` or `--choice <id>` when more than one is offered; `--key <path>` selects a key file, otherwise OpenSSH may use a registered public key through its agent. Run it in a terminal; it waits up to two minutes for a key touch or prompt. Reply `/tenet sign @<evaluation>` with the printed SSH signature. |
| `tenet agent check [card]` | Checks reference agent cards, permissions and references. Omit the card to check them all; add `--json` for structured output. |
| `tenet build --target agents-md [--check]` | Regenerates managed host bindings. `--check` reports drift without writing. With `--target claude-code [--check \| --remove]` it manages the optional [Claude Code binding](claude-code.md): agents, skills and a hook that refuses file-tool writes to protected paths. The hook does not check shell commands or MCP tools; the pull-request check is the backstop. |
| `tenet skill list [--host <host>]` | Lists kit and project skills for host bindings. Use `--host` to filter the list. |
| `tenet context` | Selects relevant specification context. Use `--paths app.py,src/lib.py`, repeat `--paths` (for example `--paths app.py --paths src/lib.py`), or use separate values after one flag (`--paths app.py src/lib.py`). Use `--ids`, `--query` or `--budget-tokens` to narrow or budget the result. Add `--include-drafts` to select labeled draft text with the same rules. |
| `tenet mcp` | Starts a local MCP server on standard input and output. It exposes context, check and status tools to a compatible host. |
| `tenet upgrade` | Refreshes the lock and managed files for the installed package version. At the same version, it refreshes the kit digest in a pristine lock and adds new files to a vendored kit; it leaves user-edited lock values alone. |
| `tenet remove` | Shows what will be removed or kept before asking for confirmation. Pass `--yes` when running without a terminal. It then lists every removed file and kept item. `.tenet/onboard/interview.json` is kept because it contains the Owner's answers. |
| `tenet doctor` | Reports tool availability, lock verification and workflow status. With `--readiness`, reports each area's readiness and the human decisions by lane instead. Areas are `areas` in `tenet.yaml`, or else one per CODEOWNERS pattern. With `readiness.areas.<area>.max_run_minutes`, the area is read from the default branch policy and from the newest signed list of completed test runs already on the local evidence ref, verified with the key in `TENET_SIGNING_KEY`: the latest five runs in seven days must all succeed within the limit, at least two of them separate runs. An earlier failed attempt of a run counts as a failure. The list must be signed for the current commit of the default branch, and the test workflow must be found there; otherwise the area is unknown. A list may cover less than seven days, as for a busy project, when it already holds those five; otherwise the area is unknown. Nothing is claimed about the machines, and anything missing is named. Tenet does not yet write that list, and the command cannot yet read a health result, so it reports no area ready. This report stops nothing. |
## Work commands

These commands manage a work item and append structured effects to its history. They are described in [work commands](work-commands.md).

| Command | What it does |
|---|---|
| `tenet intake` | Records what was decided about a request: `--disposition admitted`, `linked`, `deferred`, `rejected` or `already-resolved`, with a one-line `--reason`. `--source <ref>` names the request by its identifier, never its text; `--show` reads the current state and the request ID. A change names what it replaces with `--supersedes <event-id>`. A new entry is a draft: it counts once it is merged into the default branch. It needs an origin remote, writes local records only, and approves nothing. Only records on the default branch count; where this clone cannot tell which branch that is, nothing is shown as effective. A request ID follows the repository address, so after a rename the command only warns that the source is recorded under another ID. The records are ordinary files in Git: rewriting history can lose one, and the command does not check by itself who made a decision. |
| `tenet new` | Creates a work packet and branch. For `--type factory` only, `--purpose <purpose>` says why the work is done, and `--improvement <reference>` gives the evidence for an `improvement` purpose. `--parent <work>` makes the item a child of a campaign ([owner controls](owner-controls.md#campaigns)). `--request <id>` creates the work for one intake request; running it again returns the same work. |
| `tenet import` | Creates unapproved work from local Markdown files and folders, or with `--format issues` or `--format pull-requests` from `gh issue list --json` or `gh pr list --json` output. JSON input needs the matching `--format`; `--format folder` names the local-file import. Only `.md` files are read in a folder; links are refused. A source already imported is left alone; a changed one is refused. The file or folder must be inside the project, and a real import needs a clean working tree apart from it, so commit other changes first. Commit one import before starting the next; an uncommitted earlier import is refused. Real imports need an `origin` remote and a known default base branch; `--dry-run` needs neither and writes nothing. `--json` prints the result as JSON. |
| `tenet status` | Shows current work state, requests, leases and conflicts. `--reviews` lists work waiting on the Owner, blocked by an escalation or at review, oldest first; it excludes quick pull-request work and stops nothing. |
| `tenet next` | Shows a work item's next actions. |
| `tenet inspect` | Inspects local work events, decisions, leases, runs and pins. It does not show answers given on GitHub; read the records ref as shown in [Records](records.md#answers-given-on-github). |
| `tenet lease` | Takes or renews an advisory work lease. |
| `tenet release` | Releases an advisory work lease. |
| `tenet assign` | Creates a bound agent step assignment. |
| `tenet move` | Moves a work item to a station or holding status. |
| `tenet task` | Completes a work task (`tenet task done <task-id>`). |
| `tenet escalate` | Blocks a work item and requests a decision. |
| `tenet decide` | Answers a locally provable work decision. |
| `tenet resolve` | Requests forge resolution of an event conflict. |
| `tenet result` | Accepts a step result and appends its proposed events. |
| `tenet record` | Records a run event or an independent test pin. |
| `tenet resume` | Finishes partly appended local effects and reports next actions. |
| `tenet close` | Computes and closes a work item's endpoint. |

The reference runner has its own commands, in [reference runner](reference-runner.md).

Readiness (`tenet doctor --readiness`) and status (`tenet status`, including `--reviews`) reports do not change approvals or merge decisions.

For area readiness, the recorder measures each test attempt from its earliest job start to its latest job finish.
It uses the workflow conclusion for the latest finished attempt and includes job results from earlier attempts,
including failures followed by a retry. It reads jobs for up to 50 runs and can use a shorter recent window when
every omitted run finished before it. Incomplete or changing forge results leave test-run readiness unknown.
The report does not assess the machines that ran the jobs.

For a GitHub pull request, fetch the records ref and list the observations for that pull request and the filed decisions:

~~~sh
git fetch --no-tags origin refs/tenet/records:refs/tenet/records
git ls-tree -r --name-only refs/tenet/records -- decisions/ observations/pr-7/
~~~

Replace `7` with the pull-request number. The `decisions/` list includes requests and presentations and is shared across pull requests; filed answers are under `decisions/<key>.json`. The matching observation is under `observations/pr-7/<key>.json`. See [Records](records.md#answers-given-on-github) to read a file.

## CI commands

The GitHub Actions workflows configure and run these commands for you.

| Command | Behavior |
|---|---|
| `tenet verify --local` | Runs configured checks on the working tree against the default branch's merge base, builds the bundle without network calls, and prints a local preview proof card. |
| `tenet verify --run-checks` | Runs configured checks and creates an evidence bundle. At `observe` and `protect`, an existing check runs its target-policy `setup` and `run`; a pull request's replacement command is marked proposed and takes effect after merge. New check names are marked as proposed and can run. At `verify` and `assure`, only target-policy checks run. |
| `tenet verify --bundle` | Collects evidence from existing CI reports. |
| `tenet verify --record` | Posts or updates the GitHub check and keeps a proof record. |

The 0.1 proof card is advisory. Alpha.1 can enforce rule modes; repository branch protection still decides which required checks stop a merge.

Since 0.3.0, `verify --record` can sign an evaluation receipt, write it to `refs/tenet/evidence/` and publish the check. Missing signing material adds `unsigned` with `failure` at `verify` or `assure`. An ordinary pull request delivery whose listed PR heads no longer match the workflow head can return `TN-RECORD-STALE-DELIVERY` with no card or receipt; rerun verification on the current PR head.

For advisory mutation evidence, configure `report: mutation` and a `dimension` on the check. `tenet verify --local --json` includes admitted reports in `result.card["x-mutation"]`; it does not add them to test totals. See [check categories and mutation](owner-controls.md#check-categories-and-mutation).

## Repository-only specification reader

From a checkout of Tenet itself, run:

~~~sh
node pkg/independent-reader/cli.mjs <input.json|input.yaml>
node pkg/independent-reader/compare.mjs
~~~

The reader does not use the SDK, network or a model, and it does not gate `tenet check`. It is not in the npm package. The comparison reports 90 agree and 1 partial across 91 fixtures; the partial case measures Git batching, not reader behavior.

## Historical proof backfill

Use the protected **Tenet historical records backfill** workflow in GitHub Actions. It accepts comma- or space-separated pull request numbers and runs only from the repository's default branch. Set `test_workflow` to the historical producer's workflow name or file (this repository defaults to `CI`). Leave `dry_run` enabled to validate and print the resulting cards without reading or writing `refs/tenet/records`; choose `false` only after reviewing that output.

The one-off workflow accepts only merged pull requests. It requires a completed CI run and every `tenet-bundle-*` artifact for the exact final head, and it re-runs the normal deterministic card evaluation without publishing a check. The record preserves the pull request, final head, base, merge commit, run and attempt, artifact IDs, and surviving review IDs and content digests. It is explicitly `backfilled`, its badge is `advisory`, and its strength is conservatively `ci` / `self`: the backfill does not claim live-recorder independence, a signature, an approval, or evidence that no longer exists.

Missing, expired, malformed or identity-mismatched bundles stop that PR backfill without writing its record. Reviews are copied only as surviving forge observations; they are not reconstructed as approvals. Real writes use the existing records-ref compare-and-swap writer and are idempotent by immutable record path. Re-running the same inputs is a no-op; a path holding different bytes is refused. This workflow is intentionally one-time recovery, not a substitute for the recorder, and it does not publish checks, signed evidence or missing historical review decisions. No backfill network operation is available from the public CLI.

## Alpha.1 records

Since 0.2.0, Alpha.1 keeps immutable decisions and presentations under `decisions/requests/` and `decisions/presentations/`. Forge observations go to `observations/pr-<n>/`; work events go to `works/pr-<n>/events/`. Live forge replay is parked; it is not planned for a release.

Common alpha.1 findings include `TN-MIG-LEGACY` for legacy import facts, `TN-EV-*` for event graph and replay problems, `TN-DEC-*` for request and answer binding, `TN-GATE-*` for gate refusal or missing inputs, and `TN-RECORD-TIP` or `TN-EV-DUP` for record-store problems. The exact code, severity and fix are in the technical contract.

## Network access and output

Use `onboard.exclude` in `tenet.yaml` to keep matching folders out of onboarding inventory:

~~~yaml
onboard:
  exclude:
    - "archive/**"
    - ".archive/**"
    - "old/**"
~~~

- npm install and uncached npx invocations reach the registry. A host that launches MCP through npx may need the registry too. The installed `tenet mcp` executable serves context locally.
- `init` and `upgrade` normally look up the package's integrity on npm. If the lookup fails, interactive `init` offers to record local integrity. With `--yes` or with `upgrade`, run the command again with `--offline` to choose local integrity. When the registry becomes reachable, use `tenet upgrade` to refresh the pin for GitHub CI.
- Inventory, blessing, specification checks, the board, context, doctor and removal use local data. Your agent may use its model provider. The GitHub CI commands need their workflow environment and reject `--offline`.

Global options include `--cwd <path>`, `--json`, `--quiet`, `--verbose` and `--offline`. With `--json`, stdout contains one object with `ok`, `command`, `version`, `result` and `errors`. Human notices go to stderr in that mode.

| Exit | Meaning |
|---|---|
| 0 | Success, including advisory findings |
| 1 | A check failed |
| 2 | Invalid usage, including blessing without a terminal |
| 3 | An environment problem, such as a missing repository or an unavailable registry |
| 4 | A policy refusal |

A blessing session exits 0 when it finishes without errors, even when it blesses nothing or you choose to skip sections. Unresolved review errors exit 1. Blessing needs a terminal and exits 2 without one.

See the [command contract](../tenet/specs/tech-spec/contracts.md#8-commands) for exact output shapes and error codes.
