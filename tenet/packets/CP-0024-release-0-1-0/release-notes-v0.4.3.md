# Tenet 0.4.3

Careful changes now run from start to finish, as an early preview. Version 0.4.2 was never published to npm; everything planned for it is here.

- **Careful changes, start to finish.** After shaping, Tenet asks for your approval on the pull request. When you approve, the runner writes and pins the tests, builds, verifies and marks the pull request ready. Stop, revise, a withdrawn approval or an edit to what you approved never counts as an approval.
- **Proof that tests failed first.** For careful changes, Tenet runs the new tests on the code without the change, and each must fail there. The agent's word no longer counts.
- **Setup asks who approves.** `tenet init` asks which GitHub account may answer approval requests. In an existing setup, add `forge_accounts: [<your account>]` to your entry under `owners` in `tenet.yaml`, and merge that before you start a careful change: Tenet reads it from the target branch.
- **A clean first setup.** `Tenet tests` passes with a message, and checks nothing, on the pull request that first adds Tenet.
- **Re-runs keep their proof.** Re-running only the failed jobs no longer loses the proof of a merged change.
- **Tests with sub-tests** can prove an acceptance item.
- **A visible Acceptance section** in the pull request template.
- **Clearer errors.** `tenet split` explains a wrong section, a missing document or a bad path. A damaged `.tenet/manifest.json` or `.tenet/manifest.local.json` stops the command, changes nothing, and tells you how to recover.
- **Time limits hold.** A check that reaches its time limit now ends, even when a program it left running keeps its output open.
- **Clearer setup.** Running `tenet init` again lists only the local settings it will change, and points an older installation to `tenet upgrade`.
- **Safer `tenet new`.** Two commands run at the same moment, even in linked worktrees, get different `CP` numbers.
- **Honest board.** `tenet board` reports current proof as unknown unless it can confirm it.
- **Health decisions.** An answer to a health-regression request is accepted instead of failing on its commit ID.

**To upgrade:** install `@vedprakash-m/tenet@0.4.3`, then run `tenet upgrade` in your repository. If you use the runner, install `@vedprakash-m/tenet-runner@0.4.3` too. There are no migrations. If a 0.4.1 runner was interrupted while saving a result, finish that change with 0.4.1 first; 0.4.3 stops and tells you so.

**Known problems**

- Careful changes were tried on the released packages with a stand-in for GitHub, the agent host and CI. No live project has completed one yet.
- The proof that tests failed first works only for Node projects with their packages installed in your main checkout. In other projects, and in Node projects that also have a Python or similar manifest, the result is inconclusive and a careful change stops before the build. It is also inconclusive when the project's dependencies already differ from the code without the change.
- Setup commands from `tenet.yaml` are not run for this proof. If your tests need a build, put it inside the test command; otherwise a test can fail first for the wrong reason. The check needs a test report: `junit`, `ctrf`, `go-test-json` or `jest-json`.
- A pin and its test result are records in your own branch. They keep an agent on track; they are not proof against someone who edits those files by hand. The checks on the pull request are.
- Answer the approval request with a comment, as it shows; GitHub does not let you approve a pull request you opened. At the `verify` and `assure` levels, the person who opened the pull request cannot approve it, so someone working alone can finish careful changes only at `observe` or `protect`.
- No Claude Code or Copilot CLI version is listed as tested yet. Start the runner with `--adapter <name> --allow-untested`.
- A test for something new must load it inside the test case. A test file that cannot load proves nothing.
- When the first setup merges, the proof card on that commit says `waiting for tests`. Its ticks for weakened tests and protected files mean nothing there, because no tests ran.
- `tenet board` always ends with `TN-GATE-UNKNOWN` when it has pull requests to show, because it cannot confirm current proof by itself yet. The recorded results above that line are still right.
- On a busy Windows computer the runner can refuse to start because it cannot tell whether an earlier run has finished. Wait a moment and try again. If it keeps refusing and nothing is running, use `stop --release-uncertain`.
- If a check leaves a background program running that keeps its output open, Tenet waits until the check's time limit (30 minutes unless you set `timeout_minutes`), then reports a time-out. The background program itself may keep running.
- Verified outcomes are unsigned unless your project runs at the `verify` level.
