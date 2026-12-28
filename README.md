# Tenet

**Agents build what you meant, and you can see that they did.**

[![npm version](https://img.shields.io/npm/v/%40vedprakash-m%2Ftenet)](https://www.npmjs.com/package/@vedprakash-m/tenet)
[![CI](https://github.com/vedprakash-m/tenet/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/vedprakash-m/tenet/actions/workflows/ci.yml)
[![Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Tenet is an open standard and CLI for **spec-driven development with AI agents**, from one developer and one agent today to **governed software factories** tomorrow. It is the intent and proof layer between you and whatever agents write your code:

- **Your intent becomes specifications you approve:** drafted by your agent from your own code and docs, and read and blessed by you.
- **Your agents work from what you blessed,** not from guesses.
- **Every pull request proves itself against it.**

Tenet is not another coding agent. It never calls a model, works with the agent you already use, and is built on an open, tool-neutral standard.

## Where Tenet fits

| You already have | It answers | What's missing |
|---|---|---|
| A coding agent (Claude Code, Copilot, …) | *How do I write this code?* | Whether the result is what you meant |
| `AGENTS.md`, `CLAUDE.md`, instructions | *How should the agent behave?* | Nothing checks that it did |
| CI and tests | *Does the code run?* | Which intent each test proves, and whether a test was quietly weakened |
| A factory platform or orchestrator | *Which agent does which work, and when?* | A shared, checkable record of what was intended and what was proven |
| **Tenet** | ***Is this change what we agreed, and can it show it?*** | |

## What it looks like

On every pull request, Tenet posts a proof card, a plain summary of what the change touches and what it proved:

~~~text
Tenet proof · 9b41d0 (merge candidate) · advisory
Your intent this change touches
  R-1 blessed · "A payment that times out is retried once, never twice"
Acceptance
  ✓ AB-1 · test passed on this commit · one retry after timeout
  ! AB-2 · no test · nothing tagged [AB-2]
Tests 214 passed · ✓ no weakening detected by these checks
~~~

You see at a glance what the change promised, what was proven on the exact commit, and what still isn't covered. You don't have to read the code to learn that.

## Quick start

You need Node.js 22+, Git 2.40+, and a coding agent. Install Tenet:

~~~sh
npm install --global @vedprakash-m/tenet@0.4.8
tenet --version
~~~

In an existing repository, preview and apply the setup, then take stock:

~~~sh
git switch -c tenet-setup
tenet init
git add -A
git commit -m "Set up Tenet"
tenet onboard --inventory-only
~~~

Tenet shows every setup write before applying it. Review the setup plan before
you confirm. Push the branch with `git push -u origin tenet-setup`, open a pull
request, and merge it before you draft. The last command only lists what the
repository holds; it drafts nothing. Then ask your agent to follow the installed
`tenet-draft-specs` skill, review every citation and conflict, then bless the
sections yourself. Never ask the agent to bless on your behalf.

For a new project, run `init` before the repository's first commit so Tenet
writes the starter `tenet/intent.md`, then check the initialized commit:

~~~sh
git init -b main
tenet init
git add -A
git commit -m "Start project"
tenet check
~~~

You can also copy [the starter repository][starter]. If a global install is
unavailable, use the same version with
`npx -y @vedprakash-m/tenet@0.4.8`.

If Tenet cannot reach the public npm registry, it asks whether to record local
package integrity; answer `y` (Enter cancels), or run `tenet init --offline`,
which skips that lookup; it does not install Tenet without npm.
In an unattended terminal, add `--yes` as well.

The [quick-start journeys][quick-start] cover existing repositories, new
projects, existing CI, local settings, agent prompts, and packed candidates.
The candidate proof runs the shipped starter and all four temporary-repository
fixtures on Linux, macOS, and Windows. The automated proof does not run the
agent or the runner; those stages need a qualified host and a person.
[Careful changes are an early preview: they have not run on a live project yet.](docs/status.md#shipped-by-release)

## How it works

~~~mermaid
flowchart LR
    A[Your code and docs] --> B[Your agent drafts specs]
    B --> C[You bless them]
    C --> D[Agents work from blessed specs]
    D --> E[Proof card on every pull request]
    E -.->|code shows a spec is wrong| B
~~~

- **Specifications are the source of truth.** Blessed text stays in force until you bless a change. Edits wait for your approval, and if cited code changes, Tenet asks you to confirm.
- **Proof, not claims.** Results come from tests that ran on the exact commit, tied to the requirements they prove, never from what an agent says it did.
- **Adopt in steps.** Tenet starts by observing. You choose which rules advise and which enforce, one rule at a time, and making a rule stricter needs an approved policy decision.
- **Open and neutral.** No vendor lock-in, no model calls. Tenet itself sends your code nowhere. Drafting happens with your own agent, and in CI Tenet reports only to your own GitHub repository.

## What you get in 0.4.8

- **Onboarding** for an existing repository or a new project, with source-cited drafts and conflicts listed, never silently resolved.
- **Blessing** in your terminal, section by section, with a log of who blessed what.
- **Agent context:** your agents get only the blessed specifications their task touches, through `AGENTS.md`, skills or a local MCP server.
- **Proof cards** on GitHub pull requests, including from forks: requirements touched, tests that passed on the tested commit, and deleted or skipped tests.
- **Rules you turn on,** signed evidence and the two-job verifier (shipped in 0.3.0), and the full board.
- **Clean setup and removal.** Every file Tenet writes is listed first and recorded, and `tenet remove` undoes exactly that while keeping your specifications.

New in 0.4.8:

- **Agents can build your project.** Build output your `.gitignore` covers, such as `dist/`, is deleted after each agent step instead of stopping the runner.
- **Upgrades name the files they left alone** because you edited them.

Added in 0.4.7:

- **Careful changes in Python projects** that use pytest, with `pip` or `uv`. Tried with invented projects, not on a live one.
- **The runner goes on to the build by itself** once the tests are pinned. In 0.4.3 to 0.4.6 it stopped there.
- **A Python test check that finds pytest** from the first run.

Added in 0.4.6:

- **Owner controls:** approvals by risk, an express lane, delegated decisions, campaigns, security-key signing and continuing promises. None has been tried on a live GitHub project. See [owner controls](docs/owner-controls.md).
- **Imports and a Claude Code binding.** `tenet import` and `tenet build --target claude-code`.
- **Saving a record no longer slows down as history grows.** See [what works today](docs/status.md).

Added in 0.4.5:

- **Merge safety reports more,** and you can set a starting commit for merge records. It reports; Tenet does not itself stop or make a merge. In 0.4.5 it did not hold express or quick work; in 0.4.6 it can, at `verify` or `assure`, when `health-ratchet` is enforced and the starting commit is approved. At `observe` and `protect` it only reports, and at `assure` a starting commit cannot be approved yet. See [set a starting commit](docs/health.md#set-a-starting-commit). Not yet tried on a live GitHub project.
- **A shorter wait after each runner step.** The runner notices within a quarter of a second that a step has finished, where it could wait up to ten seconds.

Added in 0.4.4:

- **Merged changes keep their proof.** With the standard setup, versions 0.4.0 to 0.4.3 never counted a merged change as verified. Run `tenet upgrade` and merge the files it changes to get the fix.
- **Careful changes count as verified.** `tenet board` marks them as unsigned and shows when you approved your own change. Changes approved only on your computer, or started before 0.4.4, do not count.
- **Stricter checks.** A local approval counts only for what it answered, and Tenet can confirm that its own code health checks analyzed every expected file.
- **The runner starts more reliably on Windows.**

Added in 0.4.3:

- **Careful changes, start to finish.** The runner goes from a shaped change to your approval, the tests, the build and a pull request that is ready for review. This is an early preview: it has not run on a live project yet.
- **Proof that tests failed first.** For careful changes, Tenet runs the new tests on the code without the change. For now this works for Node projects with their packages installed.
- **Setup asks who approves.** On a first setup, `tenet init` asks which GitHub account may answer approval requests. The prompt is skipped with `--yes`.

Also added in 0.4.3 (version 0.4.2 was never published):

- **Clearer errors and setup.** `tenet split`, `tenet init`, `tenet upgrade` and `tenet remove` say what is wrong and what to do next.
- **Safer work numbers.** `tenet new` never gives two changes the same number, even when two commands run at the same moment.

Added in 0.4.1:

- **Verified quick changes.** After a pull request merges and the test workflow passes on the default branch, the recorder writes whether the change proved its acceptance items. `tenet board` counts the ones that did and says how many are unsigned.

Added in 0.4.0, the careful lane:

- **Work commands.** Sixteen commands (`new`, `status`, `next`, `move`, `result`, `decide`, `escalate`, `resume` and more) manage a work item. See [work commands](docs/work-commands.md).
- **The reference runner.** `@vedprakash-m/tenet-runner` runs work items in their own worktrees. See the [reference runner](docs/reference-runner.md).
- **Quick start** for new projects and existing repositories.
- **One matched pair.** Core and runner ship together at the same version.
- **Advisory health** for this repository, and a records publishing workflow on `refs/tenet/records`.
- `tenet check` before onboarding reports `TN-ONBOARD-REQUIRED` and exits 1.

See the [changelog](kit/CHANGELOG.md) for details.

## Commands

| Command | What it does |
|---|---|
| `tenet init` | Shows the setup plan and installs the files you approve |
| `tenet onboard` | Takes stock of your project and prepares the drafting assignment; `--card` summarizes the draft |
| `tenet bless` | Reads and blesses specification sections in your terminal |
| `tenet check` | Checks structure, citations and integrity |
| `tenet board` | Shows work, decisions, reviews, runs, specification debt and flow; `--open` writes and opens an HTML page |
| `tenet level` · `tenet rules` | Sets the project's policy level and each rule's mode |
| `tenet fix` · `tenet split` | Repairs mechanical specification problems, or moves a section into its own part |
| `tenet context` · `tenet mcp` | Gives agents the relevant blessed context, directly or over local MCP |
| `tenet verify` | Runs in CI: collects test evidence and posts the proof card |
| `tenet upgrade` · `tenet remove` | Updates or cleanly removes Tenet's files |
| `tenet doctor` | Checks your tools, the lock and the workflows |

## Works with

- **Agents:** Claude Code, GitHub Copilot, and any agent that reads `AGENTS.md`, loads skills or connects to MCP.
- **Forge:** GitHub Actions for proof cards. Everything else works locally without GitHub.
- **Platforms:** Windows, macOS and Linux.

**Using GitHub Copilot?** [Tenet for GitHub Copilot](https://github.com/vedprakash-m/tenet-copilot), a full implementation inside VS Code and the GitHub Copilot app, is in progress.

## Install from a release tarball

If your npm registry or corporate mirror has not synced Tenet, npm install and npx may return 404. Download or build the release tarball, then verify it. GitHub tags start with `v`; package and tarball versions do not. The repository flag targets Tenet when you run this from your own project:

~~~sh
gh release download v<version> --repo vedprakash-m/tenet --pattern "vedprakash-m-tenet-<version>.tgz"
gh release download v<version> --repo vedprakash-m/tenet --pattern "SHA256SUMS"
sha256sum -c SHA256SUMS
npm install --global ./vedprakash-m-tenet-<version>.tgz
~~~

On Windows PowerShell, verify the same tarball with:

~~~powershell
$file = "vedprakash-m-tenet-<version>.tgz"; $line = Get-Content SHA256SUMS | Where-Object { $_ -match "  (?:\./)?$([regex]::Escape($file))$" } | Select-Object -First 1; if ($null -eq $line) { throw "No checksum found for $file in SHA256SUMS" }; $expected = $line.Split()[0]; if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $expected) { throw "Checksum mismatch" }
~~~

You can also download both files from the GitHub release page. The tarball includes Tenet, but npm dependencies still come from the registry or mirror configured for npm.

Once Tenet is installed, use `--offline` after the release-tarball install if network lookups are unavailable:

~~~sh
tenet init --offline
tenet upgrade --offline
~~~

`--offline` records local package integrity. Run `tenet upgrade` without `--offline` once the registry is reachable so GitHub proof cards can verify the package. If no checks appear on your pull request, check that GitHub Actions can run on the account.

## Roadmap

- **0.2.0 · Protect:** rules you turn on, decisions on pull requests, the full board.
- **0.3.0 · Verify (shipped):** signed evidence and a hardened CI verifier. An unavailable required control fails its check.
- **0.4.x · Careful lane (current):** work commands, the reference runner, and the quick start. The live real-sandbox proof is still pending.
- **Parked:** live override, live decision replay, a second-identity fork, branch protection with `neutral` and `failure`, public Sigstore, and the separate merge-queue observation feature (test results from a merge queue are read in 0.4.6). No release is planned for them; they return if users need them.

Standard milestone names and npm versions are distinct: standard `0.1.0-alpha.1` ships as npm `0.2.0`; alpha.2 ships as npm `0.3.0`; standard `0.1.0` ships as npm `0.4.0`; standard `0.1.x` point releases map to npm `0.4.x` and later point releases.

The longer arc runs from one developer and one agent to whole software factories: declared, measured and compared on the same open records. See the [vision][vision] and the [plan][plan].

## Learn more

[Getting started][start] · [Commands][commands] · [Concepts][concepts] · [FAQ][faq] · [Specifications][specs] · [Report a problem][issues]

Tenet is developed under its own standard: every change starts as a reviewed specification and is checked by independent conformance tests.

Code is licensed under [Apache-2.0](LICENSE). The standard and documentation are licensed under [CC BY 4.0][license-docs].

[start]: https://github.com/vedprakash-m/tenet/blob/main/docs/getting-started.md
[quick-start]: https://github.com/vedprakash-m/tenet/blob/main/docs/quick-start/README.md
[starter]: https://github.com/vedprakash-m/tenet/tree/main/examples/starter
[commands]: https://github.com/vedprakash-m/tenet/blob/main/docs/commands.md
[concepts]: https://github.com/vedprakash-m/tenet/blob/main/docs/concepts.md
[faq]: https://github.com/vedprakash-m/tenet/blob/main/docs/faq.md
[specs]: https://github.com/vedprakash-m/tenet/tree/main/tenet/specs
[vision]: https://github.com/vedprakash-m/tenet/blob/main/tenet/vision.md
[plan]: https://github.com/vedprakash-m/tenet/blob/main/tenet/specs/plan.md
[issues]: https://github.com/vedprakash-m/tenet/issues
[license-docs]: https://github.com/vedprakash-m/tenet/blob/main/LICENSE-docs
