# Tenet 0.4.2

A small release: clearer errors, safer setup, and a careful-change preview that stops cleanly instead of failing.

- **Clearer errors.** `tenet split` explains a wrong section, a missing document or a bad path instead of reporting an internal failure. A damaged `.tenet/manifest.json` stops `init`, `upgrade` and `remove`, changes nothing, and tells you which file to restore.
- **Clearer setup.** Running `tenet init` again lists only the local settings it will change. On an older installation, it points you to `tenet upgrade`.
- **Pull request templates.** Hidden comments in an acceptance list are ignored, as code fences are.
- **Safer `tenet new`.** Two commands run at the same moment, even in linked worktrees, get different `CP` numbers.
- **Honest board.** `tenet board` reports current proof as unknown unless it can confirm it.
- **Health decisions.** An answer to a health-regression request is accepted instead of failing on its commit ID.
- **Careful changes, early preview.** The runner saves the shaped change, keeps its pull request a draft, and stops with a clear message. It refuses changes outside the work's own folder and recovery files that don't match an accepted result.

**To upgrade:** install `@vedprakash-m/tenet@0.4.2`, then run `tenet upgrade` in your repository. If you use the runner, install `@vedprakash-m/tenet-runner@0.4.2` too. There are no migrations.

**Known problems**

- Careful changes stop after shaping. This version cannot create the Owner's approval request, so a careful change cannot be finished with the runner yet. The live sandbox proof is still pending.
- Verified outcomes are unsigned unless your project runs at the `verify` level.
