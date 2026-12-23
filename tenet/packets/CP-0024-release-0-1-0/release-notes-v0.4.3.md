# Tenet 0.4.3

Careful changes now run from start to finish, as an early preview.

- **Careful changes, start to finish.** After shaping, Tenet asks for your approval on the pull request. When you approve, the runner writes and pins the tests, builds, verifies and marks the pull request ready. Stop, revise, a withdrawn approval or an edit to what you approved never counts as an approval.
- **Proof that tests failed first.** For careful changes, Tenet runs the new tests on the code without the change, and each must fail there. The agent's word no longer counts.
- **Setup asks who approves.** `tenet init` asks which GitHub account may answer approval requests. In an existing setup, add `forge_accounts: [<your account>]` to your entry under `owners` in `tenet.yaml`.
- **A clean first setup.** `Tenet tests` passes with a message, and checks nothing, on the pull request that first adds Tenet.
- **Re-runs keep their proof.** Re-running only the failed jobs no longer loses the proof of a merged change.
- **Tests with sub-tests** can prove an acceptance item.
- **A visible Acceptance section** in the pull request template.
- **Clearer recovery** when `.tenet/manifest.local.json` is damaged.

**To upgrade:** install `@vedprakash-m/tenet@0.4.3`, then run `tenet upgrade` in your repository. If you use the runner, install `@vedprakash-m/tenet-runner@0.4.3` too. There are no migrations.

**Known problems**

- Careful changes were tried on the released packages with a stand-in for GitHub, the agent host and CI. No live project has completed one yet.
- The proof that tests failed first works only for Node projects with their packages installed. In other projects, and in Node projects that also have a Python or similar manifest, the result is inconclusive and a careful change stops before the build.
- A test for something new must load it inside the test case. A test file that cannot load proves nothing.
- `tenet board` always ends with `TN-GATE-UNKNOWN` when it has pull requests to show, because it cannot confirm current proof by itself yet. The recorded results above that line are still right.
- Verified outcomes are unsigned unless your project runs at the `verify` level.
