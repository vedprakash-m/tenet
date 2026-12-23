# Tenet 0.4.1

A small release: Tenet now records which quick changes were really verified, and first runs are clearer.

- **Verified quick changes.** After a pull request merges and the test workflow passes on the default branch, the recorder writes whether the change proved its acceptance items, with a reason for each claim that failed. `tenet board` counts the verified ones and says how many are unsigned.
- **Clearer first runs.** `tenet init` lists only files that will change and says when to commit before `tenet onboard`. `tenet verify` warns when it includes uncommitted changes. `tenet doctor` no longer claims a package is missing from the registry when it only used the local copy.
- **Safer upgrade and removal.** If `.tenet/manifest.pending.json` is damaged, `tenet upgrade` and `tenet remove` stop, change nothing and tell you how to recover.
- **Health.** A check with several reports is now required, or not, by the report each indicator uses.

**To upgrade:** install `@vedprakash-m/tenet@0.4.1`, then run `tenet upgrade` in your repository. If you use the runner, install `@vedprakash-m/tenet-runner@0.4.1` too. There are no migrations.

**Known problems**

- Careful changes are not ready for everyday use. From the documentation alone, a new careful change can stop at its first station. The live sandbox proof is still pending.
- Two `tenet new` commands run at the same moment can give both changes the same `CP` number.
- An unfilled pull request template is read as if it listed an acceptance item. Replace or delete the example.
- Verified outcomes are unsigned unless your project runs at the `verify` level.
