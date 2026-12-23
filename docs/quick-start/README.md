# Quick start with Tenet

These pages describe the two ways to try the same packed Tenet candidate:

- [Start in an existing repository](existing-repository.md)
- [Start a new project](new-project.md)

Before choosing a journey, read the [prerequisites and prompt](agent-prompt.md).
The published README quick start is mirrored in
[readme-first-screen.md](readme-first-screen.md). The reference runner is
available. The automated proof does not run it. The careful lane stops after
shaping because nothing creates the definition approval request yet; the
qualifying-host stage needs a qualified host and a person.

## What you need

- Git 2.40 or later
- Node.js 22 or later, including npm
- GitHub and GitHub Actions for pull-request proof
- A coding agent that can read repository files, edit files, run commands, and
  open a pull request
- Host or organization settings rights only when you want Tenet to register a
  local MCP entry

Tenet itself does not call a model. Its commands inspect and write local
repository files; your coding agent provides drafting and host interaction.

## Use a packed candidate

The proof path uses a release candidate tarball, not the published package or a
source checkout. Install it globally:

```sh
npm install --global ./vedprakash-m-tenet-<version>.tgz
tenet --version
```

If a global install is not available, install the candidate in the temporary
tool directory or call the package with `npm exec --package=<tarball>`.

Do not pipe an install script into a shell. npm downloads the candidate's
dependencies from its configured registry or mirror.

## Proof status

This groundwork currently proves:

1. Install and identify the packed candidate.
2. Run `init` in four temporary repository fixtures, with unattended/offline
   flags added only by the proof harness.
3. Confirm the generated setup and the shipped `examples/starter` payload with
   `doctor`.
4. Build onboarding inventories.

The `timing` CI job runs the documented new-project and existing-repository
journeys on Linux, Windows and macOS. It records the time to the first useful
finding and the full journey; either exceeding ten minutes fails the job.
5. Read the local `board`.
6. Run `check` and the configured `npm test` check in the shipped starter.

The temporary repository is never the Tenet source checkout.

The following stages are present in the journey but are not claimed as passing
yet:

- Merge the setup change and inspect its proof card.
- Complete and bless a governed specification change.
- Run a careful change through shaping with the reference runner and work commands; the flow stops there because no approval request is created yet.
- Run the shipped agent prompt on a qualifying host.

The quick-start prover prints these as `PENDING` because they need a person, a
qualified host, or a missing approval request, not because the runner is
missing. A pending stage is not a pass and does not make CI pass it silently.
The live real-sandbox careful-lane proof is still pending (L-0061 decision 4).

## Prove a candidate

```sh
npm run prove:quick-start -- --candidate ./vedprakash-m-tenet-<version>.tgz
```

The command proves the shipped starter after the selected temporary fixtures.
Use `--require-all` only when the remaining stages exist and a person and a
qualified host have completed them. It intentionally fails while the careful
approval request is missing.
