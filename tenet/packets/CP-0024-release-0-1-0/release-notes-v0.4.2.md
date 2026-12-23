# Tenet 0.4.2

A small release: clearer errors, safer setup, and a careful-change preview that stops cleanly instead of failing.

- **Clearer errors.** `tenet split` explains a wrong section, a missing document or a bad path instead of reporting an internal failure. A damaged `.tenet/manifest.json` stops `init`, `upgrade` and `remove`, changes nothing, and tells you which file to restore.
- **Clearer setup.** Running `tenet init` again lists only the local settings it will change. Your yes covers only the settings it lists, and answering no also works with `--local-hosts`. On an older installation, it points you to `tenet upgrade`.
- **Pull request templates.** Hidden comments in an acceptance list are ignored, as code fences are.
- **Safer `tenet new`.** Two commands run at the same moment, even in linked worktrees, get different `CP` numbers.
- **Honest board.** `tenet board` reports current proof as unknown unless it can confirm it.
- **Health decisions.** An answer to a health-regression request is accepted instead of failing on its commit ID.
- **Careful changes, early preview.** The runner saves the shaped change, keeps its pull request a draft, and stops with a clear message. An approval you withdraw no longer counts. The runner refuses changes outside the work's own folder and recovery files that don't match an accepted result.

**To upgrade:** install `@vedprakash-m/tenet@0.4.2`, then run `tenet upgrade` in your repository. If you use the runner, install `@vedprakash-m/tenet-runner@0.4.2` too. There are no migrations. If a 0.4.1 runner was interrupted while saving a result, finish that change with 0.4.1 first; 0.4.2 stops and tells you so.

**Known problems**

- Careful changes stop after shaping. This version cannot create the Owner's approval request, so a careful change cannot be finished with the runner yet. The live sandbox proof is still pending.
- The pull request template still shows its Acceptance example inside a hidden comment, and this version ignores hidden comments. Write a visible `## Acceptance` heading with your items outside the comment; otherwise Tenet reports `no acceptance items` and the change isn't counted.
- The `Tenet tests` check fails on the pull request that first sets up Tenet, and once more when it merges, because the base branch has no `tenet.lock` yet. Later pull requests are not affected.
- `tenet board` always ends with `TN-GATE-UNKNOWN` when it has pull requests to show, because it cannot confirm current proof by itself yet. The recorded results above that line are still right.
- Verified outcomes are unsigned unless your project runs at the `verify` level.
