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

You need Node.js 22+ and Git, in a repository with at least one commit.

~~~sh
npm install --global @vedprakash-m/tenet
tenet init       # shows every file it will write, then asks; nothing blocks a merge until you turn a rule on
tenet onboard    # takes stock of your project and prepares a drafting assignment
~~~

Then ask your coding agent:

> Use the `tenet-draft-specs` skill to draft this project's specifications from `.tenet/onboard/assignment.json`. If the skill is not loaded automatically, read `.agents/skills/tenet-draft-specs/SKILL.md` and follow it.

Your agent drafts your vision, requirements, design and plan, citing the file and line behind every statement and listing any conflicts it found. Commit the draft, then read and approve it:

~~~sh
tenet onboard --card   # summary of the draft for your pull request
tenet bless            # read and bless each section in your terminal
~~~

Merge the setup pull request. From your next pull request on, the proof card appears. [Getting started][start] walks through every step, including brand-new projects.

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

## What you get in 0.2.0

- **Onboarding** for an existing repository or a new project, with source-cited drafts and conflicts listed, never silently resolved.
- **Blessing** in your terminal, section by section, with a log of who blessed what.
- **Agent context:** your agents get only the blessed specifications their task touches, through `AGENTS.md`, skills or a local MCP server.
- **Proof cards** on GitHub pull requests, including from forks: requirements touched, tests that passed on the tested commit, and deleted or skipped tests.
- **Checks and a board** for broken citations, unblessed drafts, changed sources and specification debt.
- **Clean setup and removal.** Every file Tenet writes is listed first and recorded, and `tenet remove` undoes exactly that while keeping your specifications.

New in 0.2.0, Protect:

- **Rules you turn on.** Each rule observes, advises or enforces, set with `tenet level` and `tenet rules`. On a fixed backtest of 100 real pull requests, the two rules it covers wrongly blocked one.
- **Decisions on pull requests.** Capture is proven against recorded events and independent decision cases. The live forge replay is planned for 0.3.1.
- **Replayable records.** Work, events and decisions are typed records that replay to the same state on any machine.
- **The full board.** Work, decisions, reviews, runs, friction and 30-day flow, as JSON, Markdown or a self-contained HTML page.

See the [0.2.0 release notes][notes] for details.

## What is added in 0.3.0

- **Signed evidence:** the verifier can sign evaluation receipts with an Ed25519 key protected by the recorder workflow.
- **Two-job verification:** a test job produces evidence, and a separate recorder job validates, signs and publishes the result.
- **Candidate binding:** fixed merge-candidate checks keep candidate ID, candidate ref and member work together.
- **Hardened bundle handling:** wrong-run, partial, stale and unavailable evidence stays visible instead of becoming a passing result.

The 0.3.0 gate is the private-sandbox Ed25519 signed path: a test run, a signed evidence record kept, and a verify-level `failure` when a required control is unavailable. Branch protection and live required-status behavior, live decision replay, the second-identity fork, public Sigstore and merge-queue behavior are pending 0.3.1 observations.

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

If your npm registry or corporate mirror has not synced Tenet, npm install and npx may return 404. Download or build the release tarball, then verify it:

~~~sh
gh release download <version> --pattern "vedprakash-m-tenet-<version>.tgz"
gh release download <version> --pattern "SHA256SUMS"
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
- **0.3.0 · Verify:** signed evidence and a hardened CI verifier; the private-sandbox Ed25519 gate remains pending.
- **0.3.1:** live decision replay, second-identity fork replay, branch protection and required status, public Sigstore and the merge queue.
- **0.4.0 · Careful lane:** reference agents, independently written tests for risky changes, a minimal runner.

Standard milestone names and npm versions are distinct: standard `0.1.0-alpha.1` ships as npm `0.2.0`; alpha.2 ships as npm `0.3.0`; standard `0.1.0` ships as npm `0.4.0`; standard `0.1.x` point releases map to npm `0.4.x` and later point releases.

The longer arc runs from one developer and one agent to whole software factories: declared, measured and compared on the same open records. See the [vision][vision] and the [plan][plan].

## Learn more

[Getting started][start] · [Commands][commands] · [Concepts][concepts] · [FAQ][faq] · [Specifications][specs] · [Report a problem][issues]

Tenet is developed under its own standard: every change starts as a reviewed specification and is checked by independent conformance tests.

Code is licensed under [Apache-2.0](LICENSE). The standard and documentation are licensed under [CC BY 4.0][license-docs].

[start]: https://github.com/vedprakash-m/tenet/blob/main/docs/getting-started.md
[commands]: https://github.com/vedprakash-m/tenet/blob/main/docs/commands.md
[concepts]: https://github.com/vedprakash-m/tenet/blob/main/docs/concepts.md
[faq]: https://github.com/vedprakash-m/tenet/blob/main/docs/faq.md
[specs]: https://github.com/vedprakash-m/tenet/tree/main/tenet/specs
[vision]: https://github.com/vedprakash-m/tenet/blob/main/tenet/vision.md
[plan]: https://github.com/vedprakash-m/tenet/blob/main/tenet/specs/plan.md
[issues]: https://github.com/vedprakash-m/tenet/issues
[notes]: https://github.com/vedprakash-m/tenet/blob/main/tenet/packets/CP-0069-alpha1-contracts-blessed/release-notes-v0.2.0.md
[license-docs]: https://github.com/vedprakash-m/tenet/blob/main/LICENSE-docs
