# Previous-tools baseline for V-M1

The baseline is the repository's existing pull-request workflow without Tenet's decision projection:

1. Open the frozen PR page and its exact final-head diff.
2. Read the PR body, review threads, issue comments, merge commit, linked CI runs and referenced plan/ledger text.
3. May use `git show`, `git diff`, `git log`, `gh pr view` and the Actions page at that revision.
4. May not read `tenet board`, `refs/tenet/records`, the packet's `answer-key.sealed.md`, another participant's submission or this document's key.
5. Start the clock when the case link is available and stop on the four-answer submission or ten minutes.
6. Record each source URL, elapsed time, timeout, one-point score per question and uncertainty.

For the Tenet-first condition, begin with `tenet board`, the full records ref, packet state and cited blessed/draft specs. If those records cannot answer a question, record the first missing record and stop that submission; do not silently switch to the previous-tools condition. Run a separately timed GitHub recovery only if the protocol needs a secondary diagnostic, and keep that result separate.

Compare only correct-case time medians at equal correctness. Report:

- correct decisions / attempts;
- per-question correctness;
- median and p85 minutes for fully correct cases;
- timeout rate and number of questions answered;
- first missing Tenet record by case;
- first extra GitHub source needed by case; and
- whether the participant confused a merged PR with a completed packet or release claim.
