# Tenet 0.4.5

More of merge safety is reported on the proof card, and the runner waits less between steps.

- **Merge safety reports more.** For projects with health indicators: on a merge-queue candidate the proof card says whether what it was checked against still holds, and asks you to refresh before merging. At `verify` or `assure` with `health-ratchet` enforced, the check fails if that basis changed or cannot be read. Otherwise it only reports. Tenet does not itself stop or make a merge.
- **You can set a starting commit for merge records.** After the Owner approves it, the recorder keeps a signed receipt for each later merge at `verify` (with a signing key), and the card says when one is missing or conflicts. On an enforced project it says new express and quick work in those areas should wait; Tenet does not stop that work. See [set a starting commit](../../../docs/health.md#set-a-starting-commit).
- **At `observe` and `protect` this only reports.** No merge receipts are written there, so readiness after the starting commit stays `unknown`.
- **At `assure` a starting commit cannot be approved yet,** because a comment cannot give the in-person approval that level needs.

- **A shorter wait after each runner step.** The runner notices within a quarter of a second that a step has finished, where it could wait up to ten seconds.

- **30-day view.** `tenet board --durability` looks at changes that reached the default branch 30 to 60 days ago and counts how many of their lines were rewritten or reverted within 30 days. When history or records are missing, it says so. Add `--json` for the numbers. It blocks nothing.

**To upgrade:** install `@vedprakash-m/tenet@0.4.5`, then run `tenet upgrade` in your repository, and commit and merge every file it changed. If you use the runner, install `@vedprakash-m/tenet-runner@0.4.5` too. There are no migrations. Do this before adding a starting commit: older versions reject a `tenet.yaml` that has one.

**Known problems**

- Merge safety and the starting commit have not been tried on a live GitHub project.
- Approve the starting commit before the pull request merges. After the merge nothing is asked again; open a new pull request with the block.
- At `verify`, the person who opened the pull request cannot approve it, so a second owner account is needed.
- Tenet does not hold express or quick work while records are missing; it only says they should wait.
- Careful changes were tried on packed packages with a stand-in for GitHub, the agent host and CI. No live project has completed one yet.
- The proof that tests failed first works only for Node projects with their packages installed in your main checkout. In other projects, and in Node projects that also have a Python or similar manifest, the result is inconclusive and a careful change stops before the build. It is also inconclusive when the project's dependencies already differ from the code without the change.
- Setup commands from `tenet.yaml` are not run for this proof. If your tests need a build, put it inside the test command; otherwise a test can fail first for the wrong reason. The check needs a test report: `junit`, `ctrf`, `go-test-json` or `jest-json`.
- A pin and its test result are records in your own branch. They keep an agent on track; they are not proof against someone who edits those files by hand. The checks on the pull request are.
- Answer the approval request with a comment, as it shows; GitHub does not let you approve a pull request you opened. At the `verify` and `assure` levels, the person who opened the pull request cannot approve it, so someone working alone can finish careful changes only at `observe` or `protect`.
- No Claude Code or Copilot CLI version is listed as tested yet. Start the runner with `--adapter <name> --allow-untested`.
- A test for something new must load it inside the test case. A test file that cannot load proves nothing.
- When the first setup merges, the proof card on that commit says `waiting for tests`. Its ticks for weakened tests and protected files mean nothing there, because no tests ran.
- `tenet board` always ends with `TN-GATE-UNKNOWN` when it has pull requests to show, because it cannot confirm current proof by itself yet. The recorded results above that line are still right.
- If a check leaves a background program running that keeps its output open, Tenet waits until the check's time limit (30 minutes unless you set `timeout_minutes`), then reports a time-out. The background program itself may keep running.
- Verified outcomes are unsigned unless your project runs at the `verify` level.
- Unsigned careful results rely on records made in your own project. They do not prove that different people or agents held the roles.
- An acceptance item that no test covers cannot pass, so a careful change that has one does not count as verified.
- On Windows, the runner can miss a leftover program when the helper that started it was never recorded and has already ended.
