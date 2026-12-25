# Existing repository journey

Use this journey for a repository that already has at least one commit.

## 1. Install the candidate

For the published release, run this and skip the tarball command:

~~~sh
npm install --global @vedprakash-m/tenet@0.4.6
tenet --version
~~~

To test a release candidate, run this from the directory that contains it:

```sh
npm install --global ./vedprakash-m-tenet-<version>.tgz
tenet --version
```

For an install that must not write global or user settings, run
`npm install --save-dev @vedprakash-m/tenet@0.4.6` in the repository instead
(or give it the tarball path), and replace `tenet` below with `npx tenet`.

## 2. Preview and apply setup

Create a branch for the setup, `git switch -c tenet-setup`, then run `init` at
the repository root:

```sh
tenet init
```

Review every path and edit in the plan. `init` creates repository policy and
integrity files, asks for a test command when it cannot detect one, and lists
any workflow or host changes. Choose local host settings only when you have
authorization to change them. With `--yes`, Tenet applies repository-local
setup and does not request local settings changes.

Setup can take a few minutes. If Tenet cannot reach the public npm registry it
asks `Record local package integrity instead (same as `--offline`)? [y/N]`.
Answer `y`: pressing Enter cancels and changes no files.

If you already know the registry is unreachable, use `tenet init --offline`. In an
unattended terminal, add `--yes`; neither flag is required for the normal
interactive path.

Commit the setup files on that branch with the commands below, push it with
`git push -u origin tenet-setup`, open a pull request, and merge it through the
normal repository policy before you draft anything. CI should run on the merge
candidate, not on an untested source checkout.

```sh
git add -A
git commit -m "Set up Tenet"
```

## 3. Draft and bless the governed specification

On an up-to-date checkout of your main branch, build the onboarding inventory.
This lists what the repository holds; it does not write specifications:

```sh
tenet onboard --inventory-only
```

Ask the coding agent to follow the installed `tenet-draft-specs` skill and ask
only the questions that require your decision. Review every source citation,
open conflict, and inferred statement. Commit the drafts, inspect
`tenet onboard --card`, and bless the sections before setup becomes binding.
`tenet onboard --card` exits 2 with `TN-USAGE-ONBOARD` when no draft exists.
It exits 1 with `TN-SUBJ-DIRTY` when a draft exists but is uncommitted.

After the agent has drafted, run:

~~~sh
tenet fix
tenet check
git add -A
git commit -m "Draft specifications"
tenet onboard --card
~~~

Commit any file the card says it updated, then run `tenet bless` in your own
terminal. It asks who is blessing, then `bless / edit / reject / defer?` for
each section; type the word. Commit with the command it prints.

This stage is journey content, but the automated groundwork stops before agent
drafting and human blessing. It is reported as pending because a qualifying
host and the governed approval step are not part of the local prover.

## 4. Make the first governed change

Merge the setup pull request before creating the next change. Ask the agent for
a change the repository needed anyway. In the pull request, write
`## Acceptance` and under it `- [AB-1] <one result a test can show>`, and put
`[AB-1]` in the name of the test that shows it. If `init` found no test command,
first [configure your tests](../getting-started.md#configure-your-tests). Review the proof card at the exact merge
candidate and merge with the forge's normal approval controls.

## 5. Exercise a careful change

The work commands are part of Tenet. The reference runner is a second package;
install it at the same version:

~~~sh
npm install --global @vedprakash-m/tenet-runner@0.4.6
~~~

```text
tenet new --title "<title>" --type <type> --work-type <type> --base <branch>
tenet-runner start <work> --base <branch> --adapter <claude-code|copilot-cli> --allow-untested
```

The runner drives your own coding agent through an adapter. No named adapter
is listed as tested in 0.4.6, so without `--allow-untested` it stops with
`TN-ENV-ADAPTER-MISSING`; see [adapters](../reference-runner.md#adapters).

The `tenet new` line is a template: it makes a careful change only when you add
`--lane careful`. It switches to the
new branch; run `git switch <branch>` to return to your main branch before
`tenet-runner start`, which makes its own worktree.

`--type` and `--work-type` take names such as `feature` or `defect`. `--base`
is your main branch; without it, both commands stop in a repository where
`origin/HEAD` is not set. `tenet new` creates and switches to a
`tenet/<work>-<title>` branch and prints the work's alias, such as `CP-0001`.
Before a careful change, your entry under `owners` in `tenet.yaml` needs
`forge_accounts: [<your account>]`, merged.

See [work commands](../work-commands.md) and the
[reference runner](../reference-runner.md). [Careful changes are an early preview: they have not run on a live project yet.](../status.md#shipped-by-release)
The automated quick-start verifier does not run this stage, so it reports it
as `PENDING`.

## 6. Inspect work and specification debt

After setup:

```sh
tenet check
tenet board
```

`tenet check` exits 1 with `TN-ONBOARD-REQUIRED` until a specification draft
exists. The board still works immediately after setup and shows what remains.
If it says `No specifications found · run tenet onboard` after you ran
`tenet onboard --inventory-only`, that command only wrote the inventory and
assignment. Ask your agent to follow the installed `tenet-draft-specs` skill
and commit the drafts; rerunning the inventory alone will not create them.

The board is a view of what remains, not a replacement for review. In observe
mode it reports findings and pending work without making advisory evidence into
authorization.

## Expected outcomes

The journey succeeds through the available groundwork when the packed candidate
has the expected version, `init` completes, `doctor` reports the installation,
onboarding writes an inventory, and `board` reads the temporary repository.
The remaining card, governed-blessing, careful-lane, and host outcomes need a
person or a qualified host; the automated proof reports them as pending.
