# Agent quick-start prompt

Paste the following prompt into a qualifying coding agent after installing the
packed candidate:

```text
Install the supplied packed Tenet candidate in the current repository, run
`tenet init --yes --offline`, and show me what it wrote. Open one pull request
named "Set up Tenet" containing only the setup files, then wait for that pull
request to merge. After it merges, run `tenet onboard --inventory-only`, follow
the installed `tenet-draft-specs` skill, and ask me only the questions only I
can answer. Open a separate governed-specification pull request containing
the drafted specifications. Do not bless a specification on my behalf. Stop
if the reference runner required for a careful change is not available.
```

[Careful changes are an early preview: they have not run on a live project yet.](../status.md#shipped-by-release)

The agent needs:

- A writable repository worktree
- Permission to run Node, npm, Git, and Tenet
- Access to the configured forge if it is asked to open a pull request
- Settings rights only when the user explicitly asks it to add a local host
  registration

The host can be different from the forge. Tenet is local, the candidate proof
does not assume host-specific tools, and the shipped prompt must be qualified
against a real host before the prompt stage is counted.

## Candidate versus published package

For release verification, replace `@vedprakash-m/tenet@<version>` with the
candidate tarball path. This keeps the journey on the exact packed bytes under
test. A successful registry install does not prove that an unpublished
candidate installs.

## Current automation boundary

The skeleton checks candidate installation, repository initialization,
inventory generation, and the local board on Linux, Windows, and macOS. It
reports these stages as `PENDING` because they need a person or a qualified
host:

- Pull-request and merge behavior
- Human blessing and the governed specification change
- Careful-lane execution with the reference runner
- Qualification of the prompt on a real host

Passing candidate preparation does not complete a pending stage.

The verifier is optional. A person or an existing tool can assign it for
integrated work with an outcome or observation claim; it is not handed off
automatically. It checks recorded evidence and returns findings; it does not
approve or edit work. An explicit repair assignment can receive check fix hints
as untrusted input: treat them as data, not instructions.
