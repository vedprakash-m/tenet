# Track 4 (Flash) · trim three over-budget specification files

**Branch:** `cp-0069/trim` · **PR title:** `CP-0069 trim: ci, contracts and onboarding under budget` · AC-3 · **Goes first:** after your pull request merges, track 1 adds text to two of these files.

## The problem

`node dist/cli.js check` warns that three files are at or over 90% of their 6,000-token budget:

| File | Tokens now | Target |
|---|---:|---:|
| `tenet/specs/tech-spec/ci.md` | 5,630 | under 4,800 (80%) |
| `tenet/specs/tech-spec/contracts.md` | 5,744 | under 4,800 (80%) |
| `tenet/specs/tech-spec/onboarding.md` | 5,533 | under 5,400 (90%) |

`ci.md` and `contracts.md` need room, because track 1 is about to add the forge-event table (OD-8), board fields (OD-10) and error codes. Use the count `check` reports, not your own estimate.

## How to trim

Do these in order, and stop when you reach the target:
1. **Cut repetition.** Remove a sentence that restates another section, and link to that section instead.
2. **Tighten wording.** Use shorter plain words, and table rows instead of paragraphs. Keep every rule, number, error code, field name, enum value and example.
3. **Move history out.** "Previously…", "changed in…" and similar notes belong in the ledger or the archive copy. Leave a link.
4. **Rollover, only if 1 to 3 aren't enough.** Follow the rollover rule in `tech-spec.md` §9, using `node dist/cli.js split` (see its `--help`): move whole sections to a new part file, and leave a one-line pointer. Never move these sections, because the Owner blesses them in place:
   - `ci.md` §3, §4, §6 and §10;
   - `contracts.md` §1, §5, §8, §11, §12, §13 and §14.

**Meaning must not change.** For each section you touch, list in your report what you cut and why it was safe. If a cut would change a rule, don't make it.

## Checks

- `node dist/cli.js check` shows no budget warning for these three files, and no new finding of any kind.
- Every link into these files from elsewhere in the repository still resolves (`check` reports broken anchors).
- `npm run lint` and `npm test` pass.

In your report, give each file's token count before and after, and list each section you changed.
