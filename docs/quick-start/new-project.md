# New project journey

Use this journey when the project is not governed yet. A starter repository can
save setup time, but this local journey also works from an empty Git
repository.

Start in a new, empty folder, with your Git name and email set. To install the
published release, run this and skip the line in the block below that installs a
tarball (that line is for testing a release candidate):

~~~sh
npm install --global @vedprakash-m/tenet@0.4.6
tenet --version
~~~

The order of the commands below matters. `tenet init` must run before the
repository's first commit so it recognizes a new project and writes the starter
`tenet/intent.md`. A repository that already has a commit is treated as an
existing project and is expected to draft that first specification through
`tenet onboard`.

<!-- tenet-quick-start:new-project -->
~~~sh
git init -b main
npm install --global ./vedprakash-m-tenet-<version>.tgz
tenet init
git add -A
git commit -m "Start project"
tenet check
~~~
<!-- /tenet-quick-start:new-project -->

## 1. Prepare the project and install the packed candidate

Run `git init -b main`, then `tenet init`, from the documented block above. To
test a release candidate, install its tarball between the two. On a shared
repository, run `git switch -c tenet-setup` before `tenet init`.

The packed candidate proves the exact bytes that a release will publish:

```sh
npm run prove:quick-start -- --candidate ./vedprakash-m-tenet-<version>.tgz
```

The prover substitutes the supplied tarball path, installs it into an isolated
global prefix, and adds `--yes --offline` only to the non-interactive `init`
invocation so the packed-candidate proof can run without a terminal or registry.
It keeps `tenet check` from passing unless it reports zero errors, warnings,
and advises.

The separate `--timing-only` proof runs both documented journeys with plain
`tenet init` and the tested tarball's SHA-512 in `TENET_INSTALL_INTEGRITY`.
It supplies a scripted terminal and default answers; it does not use
`--offline`. It reports the first useful finding and the full journey time and
fails if either is above ten minutes.

Setup can take a few minutes. If Tenet cannot reach the public npm registry it
asks `Record local package integrity instead (same as `--offline`)? [y/N]`.
Answer `y`: pressing Enter cancels and changes no files.

Answer the purpose and project-kind prompts, then `Continue? [Y/n]`. If registry verification is
unavailable, use `tenet init --offline`; add `--yes` only when running without a
terminal. Tenet writes the draft intent and repository setup but leaves the
draft unblessed.

## 2. Create the first commit

Run the two Git commands in the documented block after adding any smallest
useful source or project documentation.

Tenet needs a Git repository with a revision before onboarding. Commit the
initialized project to `main` if this is a new private project and your policy
permits it. On a shared repository, use a setup branch and merge the change
through review.

The final `tenet check` in the documented block must report no findings. It
runs on your computer and posts nothing. For a proof card on GitHub, create a
repository there with Actions enabled, add it as `origin`, push, and open a pull
request.

## 3. Draft the first specification

Ask the coding agent:

```text
Run tenet onboard and draft our specifications; ask me what you need.
```

The agent must cite observed sources, distinguish documented and asked facts,
and preserve conflicts as conflicts. When it has drafted, check the draft,
commit it, and print the summary:

~~~sh
tenet fix
tenet check
git add -A
git commit -m "Draft specifications"
tenet onboard --card
~~~

`tenet onboard --card` records the revision it read in the draft. Commit the
files it lists, then bless the sections yourself, in your own terminal:

~~~sh
git add -A
git commit -m "Record the draft revision"
tenet bless
~~~

`tenet bless` asks who is blessing, then `bless / edit / reject / defer?` for
each section; type the word. Review the vision and requirements before the
design, experience, and plan. Then commit with the command it prints.

This human and agent interaction is pending in the automated proof. The local
prover creates the onboarding inventory only.

## 4. Build the first governed slice

Use the blessed requirements for the first change and keep its acceptance
block in the pull request. If `init` did not configure a test command, add it
to `tenet.yaml` in this change ([examples](../getting-started.md#configure-your-tests)); the
proof card makes any proposed policy change visible.

A careful change also needs the runner, at the same version as Tenet:

~~~sh
npm install --global @vedprakash-m/tenet-runner@0.4.6
~~~

The work commands and the reference runner are available. [Careful changes are an early preview: they have not run on a live project yet.](../status.md#shipped-by-release)
The automated prover records it as pending instead of claiming a host run. See
[work commands](../work-commands.md) and the
[reference runner](../reference-runner.md).

## 5. Check the board

After the documented `tenet check`, inspect the board:

```sh
tenet board
```

The first board shows the local revision, pending blessing and specification
debt that the candidate can determine without forge or runner access.

## Proof fixtures

The new-project fixture is copied into a temporary directory for every
platform. The source fixture is read-only input to the proof; generated files
and Git history stay in the temporary copy.
