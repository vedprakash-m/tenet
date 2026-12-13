# README first-screen draft

> **Draft.** This copy remains draft until CP-0013 and CP-0055 merge.

The candidate-install and setup portion is synchronized with the `README.md`
first screen. The careful-change and qualifying-host portions remain pending
until CP-0020 and CP-0055 provide the required commands and runner.

# Tenet

Tenet keeps software intent, decisions, tests, and proof traceable without
putting a model inside the command. It installs a small set of repository files
and a deterministic CLI; your coding agent drafts and builds, while you review
and bless.

## Quick start

You need Node.js 22 or later, Git 2.40 or later, GitHub Actions, and a coding
agent. Install a release:

```sh
npm install --global @vedprakash-m/tenet@0.1.0-alpha.0
```

In an existing repository:

```sh
tenet init
tenet onboard --inventory-only
```

Review the setup plan, commit it on a branch, and open a pull request. Have your
agent draft specifications from the inventory, then read and bless each
section. Merge setup before asking for the first governed change.

To start from an empty repository, run `git init -b main`, create the first
commit, and use the same `init` command. A starter repository is the shortest
alternative when it is available.

If a global install fails on permissions, use the versioned package with
`npx -y @vedprakash-m/tenet@0.1.0-alpha.0` in place of `tenet`.

Paste this into your coding agent:

```text
Install the supplied Tenet candidate, run `tenet init --yes`, and show me what
it wrote. Run `tenet onboard --inventory-only`, follow `tenet-draft-specs`,
ask me only the questions I must answer, and open one pull request named
"Set up Tenet". Do not bless specifications for me.
```

The complete quick start has two candidate-install journeys and records which
steps are pending until the reference runner and work commands land:

- [Existing repository](existing-repository.md)
- [New project](new-project.md)

When setup is merged, ask for the next real change. Tenet gathers the applicable
intent and evidence; the forge's normal approval still decides the merge.
