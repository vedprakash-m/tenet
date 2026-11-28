# Track 3 (MAI) · CP-0070 round 3 fixes

**Branch:** `cp-0070/fixes` · **PR title:** `CP-0070: IDs that check asks for and fix adds; dead-path shape; Windows checksum line` · The Owner is Ved (they/them). A coordinator session reviews and merges.

## Read first

1. `AGENTS.md` at the repository root.
2. [definition.md](../definition.md): the three groups and their acceptance items (AC-…).
3. Only these spec sections: contracts §3 (requirement lines and `TN-SPEC-MISSING-ID`), onboarding §1 (the `dead-path` rule), and the install sections of `README.md` and `docs/getting-started.md`.

## The source project is private

Never read anything under `Q:\Ved\Pers\torus*`. Every repro, fixture and test is synthetic.

## Working setup

- Work only in `Q:\Ved\Pers\tenet-track3`.
- Start: `git fetch origin && git switch -c cp-0070/fixes origin/main`, then `npm ci && npm run build`. If this brief isn't on `main` yet, read it with `git show origin/cp-0070/brief:<path>`. Don't merge that branch into yours.
- Identity, set locally: `git config user.name "Ved Mishra"` and `git config user.email vedprakash.m@me.com`. Type the email as plain text.
- **Reproduce first** with a synthetic case. For group A: run `tenet init --yes --offline` in a temporary repository, then write a draft with a cited bullet under "## Users" and another under "## Requirements". Run `tenet fix`, then `tenet check`. Today `check` reports `TN-SPEC-MISSING-ID` for the "Users" bullet, and `fix` doesn't add the ID.
- **Tag every test** with its acceptance ID and entry ID, for example `test("[AC-A2] [R3-01] fix adds the ID that check asks for outside Requirements", …)`.
- **Never weaken, skip or delete a test.** Never edit `pkg/conformance/**`. If an independent case contradicts an acceptance item, stop and report; don't choose.
- **Spec changes:** AC-B1 changes onboarding §1. Write that change in the same pull request and mark it **proposal** in the body. If you add or change a message, also update the contracts and messages specification, not only `src/core/messages.ts`.
- **Kit changes** (AC-A3 edits `kit/skills/draft-specs/SKILL.md`):
  - recompute `examples/starter/tenet.lock` `kit_sha256`, and update the lock's `sha256` entry in `examples/starter/.tenet/manifest.json`;
  - list every pinned value in `pkg/conformance` that changes as a result, such as scenario hashes. Don't edit them: the independent writer updates them in a paired pull request.
- **Before pushing:** `npm run lint`, `npm test` and `node dist/cli.js check` all pass. The only allowed failures are the pinned conformance values you listed.
- Open one pull request. CI must pass on Linux, Windows and macOS, apart from those listed values. Don't merge.

## Notes per group

- **A:** keep the rule where contracts §3 puts it, and don't change which lines need an ID. `fix` should number new IDs with the project's `id_prefix`, skip the "Completeness checklist", and leave fenced code alone, as `check` does.
- **B:** the change must not drop any of today's correct `dead-path` findings. Add one test for a route-like `/a/b` that is skipped, and one for a `/docs/missing.md` that is still reported.
- **C:** fix both documents the same way. If you change the release workflow instead, say why in your report. The simplest fix is in the docs.

## Report back

```
Track 3 · CP-0070 · PR #<n> · head <sha>
Reproduced: <A, B, C: yes / no, with what you saw>
AC items: <id: done / blocked, with test names>
Spec proposals: <files and sections>
Pinned conformance values that change: <file · field · old → new, or none>
Not done / risks: <list>
```
