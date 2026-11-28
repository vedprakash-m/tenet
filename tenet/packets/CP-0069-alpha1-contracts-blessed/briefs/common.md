# CP-0069 briefs · common to every track

You are one of three model tracks getting the protect release (0.2.0, the plan's alpha.1) ready to build. A coordinator session reviews and merges. The Owner is Ved (they/them). **This packet writes specification text and test cases only. It builds no alpha.1 code.**

## Read first

1. `AGENTS.md` at the repository root.
2. [definition.md](../definition.md): the work, the scope list and the acceptance items (AC-…).
3. [L-0043](../../../ledger/L-0043-owner-decisions-0.2.0.md): the Owner's decisions OD-1 to OD-14. They bind you. Never reopen one.
4. Your own brief, and only the files it names.

## Working setup

- Work only in your own track folder, `Q:\Ved\Pers\tenet-track<N>`.
- Start: `git fetch origin && git switch -c cp-0069/<slug> origin/main`, then `npm ci && npm run build`. If these briefs aren't on `main` yet, read them with `git show origin/cp-0069/briefs:<path>`. Don't merge that branch into yours.
- Identity, set locally: `git config user.name "Ved Mishra"` and `git config user.email vedprakash.m@me.com`.
- **Spec text** uses plain words (UX spec §8). Keep each section's meaning unless your brief says to change it. When you change a section, bump nothing in its front matter by hand: run `node dist/cli.js fix` to refresh digests.
- **Never weaken, skip or delete a test.** Only track 2 edits `pkg/conformance/**`.
- **Disagreements stop the work.** If a source contradicts an Owner decision, or a rule can't be written without inventing one, stop and put it in your report as an Owner question, with options and a recommendation. Never choose.
- **Before pushing:** `npm run lint`, `npm test` and `node dist/cli.js check` all pass.
- CI must pass on Linux, Windows and macOS. Don't merge.

## Report back

```
Track <N> · CP-0069 <part> · PR #<n> · head <sha>
AC items: <id: done / partly / blocked, with evidence>
Files and sections changed: <list, with token counts before → after where budgets apply>
Scope list changes: <sections added or removed, or none>
Owner questions: <Q-n · question · options · recommendation, or none>
Not done / risks: <list>
```
