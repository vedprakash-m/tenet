# Changelog

All changes to the standard and kit. Each release lists added, changed, deprecated and removed rules, and the migrations it ships (PRD R-004).

## 0.4.8

### Changed

- After each agent step, the runner deletes new files that the project's own `.gitignore` covers, such as build output in `dist/`, instead of refusing the step. A later step that needs them has to create them again. Still refused: files Git does not ignore, changes to ignored files that were there before, ignored files handed in as a result, and files hidden by a rule the agent added or changed.
- The error for a `tenet.yaml` that does not match its schema no longer names alpha.0.

### Fixed

- `tenet upgrade` names each file that it left alone because you edited it, when the new version changes that file.
- A second `tenet upgrade` no longer drops the `.gitattributes` line of `tenet/intent.md`.
- The announcement count no longer stops at a work folder without a `packet.yaml`.

## 0.4.7

### Added

- Careful changes in Python projects. The proof that new tests fail without the change runs pytest in the project's existing environment, editable installs and `uv` included, and imports the code without the change. If the environment is missing, unsafe or does not fit that code, the result is inconclusive and the build does not start. An installed copy of the project never stands in for the code without the change, and an import error counts as a failure only when the project's own code is what is missing. Nothing is installed.

### Changed

- `tenet init` writes a Python check that finds pytest (L-0068): `pip install -e . pytest` when `pyproject.toml` declares no `test` extra, and `uv run --no-sync python -m pytest` after `uv sync --all-extras --all-groups` when there is a `uv.lock`. Existing `tenet.yaml` files are not changed.

### Fixed

- After the Owner's approval and the pinned tests, `tenet next` names `tenet move --to build`, and the runner continues to the build by itself. In 0.4.3 to 0.4.6 it named no command: the runner stopped there and said it was waiting for approval, unless someone moved the work by hand. This affected every careful change, not only Python.
- An agent may run the project's tests. The runner clears the check reports in `.tenet/reports/` and Python's caches before and after each agent step, and provides the empty report folder; it used to refuse the step because of them, in every language. Any other file an agent leaves outside its results is still refused, ignored or not, such as build output in `dist/`.
- When the tests cannot be shown to fail without the change, `tenet next` and the runner say so and name the next attempt.
- A pin made for an earlier test attempt or an earlier definition no longer counts as the current one.
- `docs/two-job-verifier.md` and a failed release upload now show the right version and npm's own reason.

### Known limits

- Tried with invented projects, a stand-in forge and a stand-in agent host, not on a live GitHub project. Go, Rust, Java, conda and Poetry-only projects, and Python test runners other than pytest, are still refused.

## 0.4.6

> None of this has been tried on a live GitHub project, and no real security key has been tried. The live real-sandbox careful-lane proof remains pending.

### Added

- Approvals by risk, when `tenet.yaml` lists `approvals`; an express lane, when it has `express`; delegated decisions (`/tenet delegate`, `/tenet revoke`); campaigns (`campaign.yaml`).
- Signed decisions with a security key: `tenet sign` and `/tenet sign`.
- `level: assure`, with `holdout.check` and `holdout.app`: a pinned hidden-test App, two signed vision approvals on different dates, and no self-approval. The isolation of the hidden tests is declared, not proven.
- Request records: `tenet intake` and `tenet new --request`. Area readiness from signed test runs and health, with `readiness.areas.<area>.max_run_minutes`; report only.
- The recorder reads merge-queue test runs and keeps candidate-only proof for them.
- Automatic health limits, only with `health.auto_tighten: true`. Continuing promises. A promise alone starts no check; projects can opt into a post-merge verifier workflow that starts when qualifying evidence exists. Its report alone does not change a promise.
- An attribution record for every merged change; agent assignments list the `AGENTS.md` files that cover their paths; run events may carry session and preview links.
- `tenet import`, `tenet build --target claude-code`, `tenet doctor --readiness`, `tenet status --reviews`, `tenet board --durability` improvements, SARIF rule and message handling, optional `factory.yaml` routing, a verifier agent card and a stop-and-escalate skill, and fix hints for agents.
- The repository's independent specification reader and fixture comparison are available without the SDK, a network call or a model. The comparison reports 90 agree and 1 partial across 91 fixtures; the partial case measures Git batching, not reader behavior. It does not gate `tenet check` and is not in the npm package.
- Check dimensions and opt-in advisory mutation reports: `report: mutation` needs a `dimension`. Missing or malformed reports, and survivors, do not set a verdict or enter test totals.

### Changed

- An approval stops counting when its review is edited or dismissed. With `approvals` set at `verify` or `assure`, dismissal evaluates the same change again; another review remains independent.
- GitHub check conclusions are separate from proof-card badges: a failed check can still say `advisory`, and an unblessed intent does not by itself cancel explicit approvals at `verify`. Repository branch protection decides whether a failed required check stops merge.
- Visual attestations refuse missing files, files over 50 MiB, digest mismatches and more than 200 artifacts.
- At `verify` or `assure`, with an enforced `health-ratchet` and an approved starting commit, a missing merge record that reaches 24 hours holds new express and quick pull requests in affected areas opened after that boundary.
- `tenet upgrade` at the same version refuses package bytes that differ from the locally pinned ones.
- A root `factory.yaml` is a protected file, also when it belongs to another tool.
- `tenet upgrade` warns when it leaves an edited `tenet.lock` that names another version.

### Fixed

- The recorder workflow may now post its decision requests as comments (`pull-requests: write`). Until 0.4.5 the standard workflow lacked that permission, so a request could not appear on the pull request. `tenet upgrade` changes an unedited workflow; change that permission yourself in an edited one.
- Captured `/tenet` replies and reviews are no longer refused. An eligible answer is signed, kept, and evaluates the same change again. With `approvals` set at `verify` or `assure`, the recorder reads the approvals and the change once more just before it publishes a passing check; a change in that last moment can still be missed.
- Saving a record reads and writes only changed folders, refuses a path that would replace a folder or sit under a file, and two writers cannot overwrite each other.
- `tenet import` refuses a second import while an earlier one is uncommitted, and names what to commit.
- An automatic health limit that is not tightened says why on the proof card. A mutation report that is too large or timed out does not erase passing tests.
- An owner's own choice in a campaign (`/tenet pick`) no longer approves their own change.
- The runner waits briefly for a Git worktree that another runner is still registering.

### Migrations

- None. Older versions reject a `tenet.yaml` with the new keys: upgrade first.

## 0.4.5

> Merge safety and the starting commit have not been tried on a live GitHub project.

### Added

- The optional `health.integration_anchor` policy block names a reviewed starting commit for merge records. A pull request that adds or changes it gets one `change-policy` approval request; a comment cannot approve it at `assure`.
- From an approved start, at `verify`, with a signing key, the recorder keeps a signed receipt for each merge and reports missing or conflicting ones. Below `verify` nothing is written and readiness stays `unknown`. Express and quick work is not held.
- On merge-queue candidates of projects with health indicators, the proof card reports whether the checked basis still holds.

### Changed

- The runner notices a finished step within a quarter of a second instead of up to ten seconds.

### Migrations

- None. Older versions reject a `tenet.yaml` with the new block: upgrade first.

## 0.4.4

> Careful changes are an early preview: they were tried from shaping to a merged pull request with a stand-in forge, agent host and CI. The live real-sandbox careful-lane proof remains pending. It is not claimed as observed or passed.

### Added

- A merged careful change can be counted as an unsigned verified outcome. The board and the announcement gate show it as unsigned, with self-acceptance and shared roles. It never counts as signed.
- Tenet records the accepted results of the test writer, builder and judge as `careful-result` evidence. Agents cannot propose it.
- For a code health check that uses Tenet's own checker, Tenet can confirm that every expected file was really analyzed. Without that proof the result is `coverage_unverified`. Advisory health never blocks.

### Changed

- The recorder reads the history it needs when its checkout is shallow, so a merged change in a project with the standard workflow keeps its proof.
- A local approval counts only for the request, definition and criteria it answered.
- The proof that tests failed first compares more of the dependency settings.
- The runner no longer refuses to start on Windows because an old process number was reused, and it refuses while a program from an earlier run is still going.
- Clearer wording about when the runner waits and what to do on a first run.

### Migrations

- None.

## 0.4.3

> Careful changes are an early preview: they run from shaping to a ready pull request with a stand-in forge, agent host and CI. The live real-sandbox careful-lane proof remains pending. It is not claimed as observed or passed.

### Added

- The recorder asks for the Owner's approval of a careful definition, and the runner continues after the answer through tests, build and verify to a ready pull request.
- `tenet record --pin-tests` runs the pinned tests on the code without the change. Each must fail there; the test writer's own words no longer count.
- `tenet init` asks which GitHub account may answer approval requests on a first setup.

### Changed

- One check decides whether a definition is approved. A stop, a revise, a withdrawn approval or an edited definition is never read as an approval.
- A test file with sub-tests can prove an acceptance item.
- Re-running only the failed jobs keeps the proof of the jobs that did not run again.
- `Tenet tests` passes with a message, and checks nothing, while the base branch has no Tenet files at all.
- The pull request template has a visible `## Acceptance` section.
- A damaged `.tenet/manifest.local.json` is reported with recovery steps.
- At the `verify` and `assure` levels a local approval counts only when its request allowed local proof.
- `tenet next` suggests a fetch of the records that Git refuses when their history was rewritten.

### Migrations

- None.

## 0.4.2

> Never published to npm. Its changes ship in 0.4.3.

> Careful changes are an early preview: they stop after shaping, because this version cannot create the Owner's approval request. The live real-sandbox careful-lane proof remains pending. It is not claimed as observed or passed.

### Changed

- HTML comments in an acceptance block are ignored, as code fences are.
- `tenet split` reports a wrong section, a missing document, a directory or a path outside the repository as `TN-USAGE-SPLIT` instead of an internal failure.
- `tenet init` lists only the local settings it will change, and points an older installation to `tenet upgrade`.
- `tenet init`, `tenet upgrade` and `tenet remove` refuse a damaged `.tenet/manifest.json` with recovery steps and change nothing. A pending manifest must match its recorded checksums.
- `tenet new` gives simultaneous commands different numbers, including in linked worktrees, and recovers from an abandoned lock.
- `tenet board` reports current proof as unknown unless it can confirm it.
- `TN-POLICY-INCOMPATIBLE` exits 1 in every mode.
- An answer to a health-regression request is accepted; its commit IDs now have the form the decision schema needs.
- The runner checks the base branch before it starts an agent, accepts core changes only in the work's own folder, checks the accepted result before it recovers, and keeps an unapproved careful pull request a draft.

### Migrations

- None.

## 0.4.1

> Careful changes are not ready for everyday use: from the documentation alone, a new careful change can stop at its first station. The live real-sandbox careful-lane proof remains pending. It is not claimed as observed or passed.

### Added

- **CP-0072 · Verified quick changes:** the default-branch recorder writes one outcome for each merged quick pull request, with a reason for every claim that was not satisfied. `tenet board` counts verified outcomes and shows how many are unsigned. Careful and deep changes get no outcome yet.

### Changed

- `tenet init` leaves files that will not change out of its plan and, in a repository without a commit, says to commit the setup files before `tenet onboard`.
- `tenet verify` warns when the preview includes uncommitted changes, and `tenet doctor` no longer claims a package is missing from the registry when it only used the local copy.
- Work commands and the runner name both ways to recover when the base branch is unknown.
- `tenet upgrade` and `tenet remove` refuse a damaged `.tenet/manifest.pending.json` with recovery steps and change nothing.
- Health decides whether a check with several reports is required from the report each indicator uses.

### Migrations

- None.

## 0.4.0

> The live real-sandbox careful-lane proof remains pending under L-0061 decision 4. It is not claimed as observed or passed.

### Added

- **CP-0020 · Work commands:** PR #194 adds local work commands for next actions, station moves, result acceptance, decisions, escalation and resume. Mutations return work state and next actions; resume reconciles local effects without launching a host or writing the forge.
- **CP-0055 · Reference runner:** PR #189 implements the draft reference runner for existing work and explicit new-work creation. It supports the settled command shape, adapter qualification, leases, local run records and opt-in transcripts.
- **CP-0013 · Quick start:** PR #190 adds existing-repository and new-project journeys, a quick-start agent prompt and local candidate proving. Qualifying-host and careful-lane outcomes remain pending until CP-0020 and CP-0055 prove them.
- **CP-0024 · Release pair:** PR #193 adds matching core and runner package groundwork, package and kit digests, provenance-gated reused publications, partial-publication reconciliation and starter-pair fixtures.

### Changed

- Work commands expose local next, move, result, decide, escalate and resume flows instead of requiring an operator to infer station effects manually.
- Reference runner transcripts remain local and opt-in. Default run records keep only allowlisted structured diagnostics.
- Release procedures validate core and runner versions, tarball digests, starter pins and partial publication as one matching pair.

### Migrations

- None.

## 0.3.0

### Added

- **CP-0021 · Adversarial conformance suite draft:** adds the red-team declaration runner, script and CI job with explicit future-case milestones. Runtime observation remains pending the independent fixture/execution decision. Requirements: R-063, R-106.
- **CP-0042 · Replay, trust and safe failure:** adds historical replay, trust observation and safe failure when required controls are unavailable. Requirements: R-026, R-035, R-110, R-217.
- **CP-0046 · Signed evidence and candidate checks:** adds receipt signing, sealed-runner checks and exact merge-candidate binding. Requirement: R-100.
- **CP-0022 · Reference agent cards:** adds the shaper, test-writer, builder and judge cards, independent-definition skills, careful-build criteria and `tenet agent check`. Requirements: R-012, R-013, R-015.

### Changed

- L-0058 D1 gates publication on the private signed path and three-platform Proving. Live observations for sealed network denial, hardware presence and additional signing backends remain pending.
- CP-0022 is in the release base; its seven reference-agent kit files and activation checks are included while host execution and qualification remain out of scope.
- Per L-0058 D2, the CP-0019 live decision replay, second-identity fork, real branch protection, public Sigstore and merge-queue observations move to 0.3.1.
- Live Owner override moves to 0.3.1. At verify and assure, an unavailable required control still fails the check in 0.3.0.

### Migrations

- None.

## 0.2.0

### Added

- **CP-0069 · Alpha.1 contracts:** settled the 0.2.0 plan, kernel, CI, board, decision, evidence, loop and message contracts used by the protect build.
- **CP-0049 · Kernel schemas:** added the eleven 0.1 kernel schemas, migration entry point and legacy packet import fixtures. Requirements: R-010, R-173, R-179, R-180.
- **CP-0007 · Events and reduction:** added work subjects, event replay and reduction, aliases, leases and strict proof/rule record readers. Requirements: R-018, R-030, R-037, R-039, R-091, R-185, R-186, R-200, R-201, R-203.
- **CP-0050 · Gate, levels and rule modes:** added gate evaluation, level and rule mode controls, and rule mode outcomes for the recorder. Requirements: R-031, R-202, R-215.
- **CP-0019 · Decisions on pull requests:** added immutable decision requests and presentations, attributed answers and decision observations. Requirements: R-090, R-101, R-102, R-108, R-123, R-177, R-203.
- **CP-0008 · Full board:** added the full work, decision, review, run, friction and 30-day flow board with `--since`, `--fetch` and `--open`. Requirements: R-032, R-073, R-082, R-216.

### Changed

- Alpha.1 rule modes can block honest mistakes; the board and records now include work events, decisions, observations and flow measures.
- Board output keeps the alpha.0 schema and fields valid while adding alpha.1 fields.
- ALG-09 now reports `tests-renamed` for a test renamed within the same file when its assertion lines are kept; renaming with assertions removed remains `removed-tests` (L-0051 B-1, #121/#119).
- L-0051 freezes the 0.2.0 backtest as a fresh 100-PR `microsoft/BotFramework-WebChat` cohort with a tests-renamed rule, and L-0052 sets the target policy to the protect column of tech-spec.md §6.1.
- The evaluator trial passed for two isolated sessions, byte for byte against the expected result and each other (#123).
- The final 100-PR backtest has 1 false block per 100 and a mean of 0.2 active Tenet minutes per PR over 100 PRs; the timings of the two blocked PRs are an Owner estimate (L-0054, #124).
- The 0.2.0 gate audit records the exact-head CI and release-gate evidence (#125); the live sandbox replay is deferred to 0.2.1 (L-0053).

### Migrations

- Legacy packet records migrate to the kernel work/event wire formats while preserving a read-only legacy packet snapshot.

## 0.1.2

### Added

- `tenet fix` writes the specification front matter for a draft that has none, and `--diff` previews its changes as a patch. `--dry-run` prints one summary line per change.
- `check` warns once per file about statements still marked `origin: inferred` (`TN-SPEC-INFERRED`), naming their IDs.
- `remove` shows *Will delete* and *Will keep* and asks before it changes anything. `--yes` skips the question; without a terminal it stops with `TN-REMOVE-NO-TTY`.
- The drafting assignment carries its interview questions, for the project's kind and in general, capped by `question_limit`.
- The inventory reports `size.documentation_tokens`. A `separate` layout gets a `docs` unit for documentation outside the code units.
- README and Getting started show a PowerShell checksum command next to `sha256sum`.

### Changed

- `check`, `fix`, `onboard --card`, `bless` and `board` share one front-matter validator. A draft with no front matter gives `TN-SPEC-NO-FRONT`, and invalid fields give `TN-SCHEMA` with each failing JSON Pointer and how to fix it. `bless` checks front matter before its first question.
- The drafting skill tells the agent to run `tenet fix` instead of writing front matter, and not to commit or open a pull request unless asked.
- The pull request that first adds Tenet isn't flagged for changing Tenet's own protected files.
- `skip-added` counts only skips inside test files. A process exit in a script is not a test skip.
- The inventory's `dead-path` finding counts only references that look like paths. Metadata keys are read only from a statement's trailing `{…}` block, and completeness checklists are not requirements.
- Onboarding skips `archive/`, `.archive/` and `old/` folders by default and lists them with the reason `archive`.
- The layout is `separate` at 20,000 source lines, 4 owner areas, or 12,000 estimated tokens of project documentation. Tenet's own records don't count. `onboard` prints the layout, the reason and each unit's paths.
- The onboarding card groups sections by file, shows the preamble as *intro* and a checklist as *checklist (n items)*, and says what the drafter could read and how many files it cited.
- `init` checks the registry before asking to continue, and offers local integrity when the lookup fails. Without a terminal it says it needs one to confirm its plan. Its plan gives a purpose for every path.
- `remove` also deletes generated state under `.tenet/` and keeps `.tenet/onboard/interview.json`.
- `fix` keeps flow or block front matter as written and changes only what it must.
- `--version` and `--help` load no command code. Help descriptions share one style.
- Shipped kit files cite only shipped files.

### Migrations

- `tenet upgrade` rewrites the `AGENTS.md` block so it no longer depends on the onboarding layout, and updates the shipped skills. A same-version upgrade after onboarding changes nothing.

## 0.1.1

### Added

- `tenet verify --local` runs your checks on the working tree and prints the proof card a pull request would get, marked as a local preview. It needs no CI event and no network.
- `bless` asks each open question in a section before blessing it, and "Decide later" on a conflict leaves only that section unblessed while the session carries on.
- `tenet <command> --help` prints that command's own options. `onboard.exclude` is documented.
- Install from the GitHub release tarball when a registry mirror doesn't have the package yet.

### Changed

- Every bless session ends with "Blessed N of M sections", also when nothing was blessed. The blessing log records each section's own review time.
- Token budgets count the section body, not front matter.
- While the documents that serve a blessed vision are still drafts, `check` reports one grouped warning instead of an error per vision item.
- The onboarding card lists open questions and says "N citations resolve (file and lines exist)". Plain `board` groups sections by file and shows their conflicts and questions. Statements inside Markdown tables are found when HTML comments sit between rows.
- `context --paths` ranks sections whose `applies_to` matches the path above catch-all sections, and keeps large catch-all sections within the budget. `--paths` takes commas or a repeated flag. `--include-drafts` selects and budgets drafts like blessed text, marked as drafts.
- Shipped skills are named `tenet-draft-specs`, `tenet-review-with-findings` and `tenet-work-a-change` everywhere. `init --host claude|cursor|copilot|vscode` adds that host's skill and MCP files; a repository with no agent setup stays agent-neutral.
- With no test runner detected, `init` asks for the test command, and with `--yes` writes no test check. It never writes `npm test` without a `package.json`.
- Generated workflows run on pull requests and on pushes to the default branch only. When a pull request changes a check's command, the card notes that the change takes effect after merge.
- Anchors keep a hash, line range and blessed commit for each citation, never the cited text. Old text is read from git history when needed.
- Clearer offline and registry messages; no Node deprecation warning on Windows; shorter first findings in `onboard`; `init` says *create* or *edit* per file; path-scoped `check` prints human output.

### Migrations

- `tenet upgrade` rewrites existing generated workflows to the new triggers, and rewrites existing anchor files without cited text. A same-version upgrade changes nothing else.

## 0.1.0

### Added

- Install Tenet in a Git repository with `tenet init`. Review the files it plans to write and choose whether to connect an existing test workflow.
- Use `tenet onboard` to give your coding agent an inventory and a drafting assignment. Review the result with the onboarding card and put approved sections in force with `tenet bless`.
- Check specification structure, citations and integrity with `tenet check`. Use `tenet board` to find drafts, edited sections and changed sources.
- Give agents relevant approved text through `tenet context` or a local MCP server.
- On GitHub, the installed workflows collect test evidence and post an advisory proof card tied to the tested commit.
- Use `tenet doctor` to diagnose setup, `tenet upgrade` to refresh it, and `tenet remove` to remove managed setup while keeping project specifications and records.

### Changed

- The first public package includes the CLI, SDK, kit and conformance examples for this release.
- Specification discovery follows the configured documents, or the one-file layout and its split parts when using that layout.

### Migrations

None.

## 0.1.0-draft · 2026-11-22

### Added

- The standard, derived from the Torus process proposal: documents and ownership gradient, change packets and lanes, thirteen stations in five phases, gates and evidence, the factory floor, flow control, change control, traceability, escalation, verification and holdout, release and observation, agent management, metrics and learning, layout, adoption.
- §18 Deliverables, distribution and execution: what ships, what a project contains, onboarding, updates, execution modes A–C, conformance, namespace, upstream feedback.
- Draft schemas: `packet`, `agent`, `tenet-profile`. Default profile.
- Draft templates, reference agents (shaper, builder, verifier, judge), judge protocol, five criteria files, station loop.

### Changed

- Renamed from the source: `factory.yaml` → `tenet.yaml`; the `factory` command → `tenet`; commit trailers prefixed `Tenet-`.
- Project layout (§3.1, §16, §18): records live in one records folder (`tenet/` by default, `paths.records`; visible `tenet/` is the project's, hidden `.tenet/` is the tool's); overlays move to `.tenet/overlays/`; schemas, templates and reference agents are read from `.tenet/kit/` and never copied; `specs/process.md` is replaced by the vendored `TENET.md` with the profile; agent path rules use `${records}`.
- Package layout: `kit/` is vendored one to one; migrations, conformance, evaluation suites and host formats ship only in the package. Added `tenet doctor` and `tenet eject`; the update bot reads the version from `tenet.lock`.

### Migrations

None.
