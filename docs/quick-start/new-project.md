# New project journey

> **Draft.** This journey tracks CP-0013 and remains draft until CP-0013 merges.

Use this journey when the project is not governed yet. A starter repository can
save setup time, but this local journey also works from an empty Git
repository.

## 1. Create the first commit

```sh
git init -b main
git add -A
git commit -m "Start project"
```

Add a project README and the smallest useful source or configuration before the
commit. Tenet needs a Git repository with a revision it can inspect.

## 2. Install and run the packed candidate

```sh
npm install --global ./vedprakash-m-tenet-<version>.tgz
tenet --version
tenet init
```

Answer the purpose and project-kind prompts. Tenet writes the draft intent and
repository setup but leaves the draft unblessed.

Commit the initialized project to `main` if this is a new private project and
your policy permits it. On a shared repository, use a setup branch and merge
the change through review.

## 3. Draft the first specification

Ask the coding agent:

```text
Run tenet onboard and draft our specifications; ask me what you need.
```

The agent must cite observed sources, distinguish documented and asked facts,
and preserve conflicts as conflicts. Review and bless the vision and
requirements before the design, experience, and plan.

This human and agent interaction is pending in the automated proof. The local
prover creates the onboarding inventory only.

## 4. Build the first governed slice

Use the blessed requirements for the first change and keep its acceptance
block in the pull request. The change should add the test command that belongs
in `tenet.yaml`; the proof card makes any proposed policy change visible.

The CP-0020 work commands are available. Pending CP-0055: the careful lane's
reference-runner step is not runnable in this groundwork. The prover records
that stage as pending instead of claiming a successful host run.

## 5. Check the board

```sh
tenet check
tenet board
```

The first board shows the local revision, pending blessing and specification
debt that the candidate can determine without forge or runner access.

## Proof fixtures

The new-project fixture is copied into a temporary directory for every
platform. The source fixture is read-only input to the proof; generated files
and Git history stay in the temporary copy.
