# Tenet 0.4.4

Finished careful changes can now count as verified, and projects that use the standard setup get their proof for merged changes.

- **Merged changes keep their proof.** With the workflow that `tenet init` installs, versions 0.4.0 to 0.4.3 could not confirm where a merge came from, so a merged change was never counted as verified. To get the fix, install the new version, run `tenet upgrade`, and merge the files it changes.
- **Careful changes count as verified.** After the merge, Tenet checks your approval, the pinned tests, the proof that they failed first, and the accepted work of the test writer, builder and judge. The board marks these results as unsigned, and shows when you approved your own change or when one account held several roles. Work approved only on your computer, or started before this version, still finishes; it just does not count, and Tenet says why.
- **Stricter approval and baseline checks.** A local approval counts only for the exact request, definition and criteria it answered. More kinds of dependency change make the "failed first" proof inconclusive instead of wrong.
- **Code health results can be confirmed.** For a check that uses Tenet's own checker, Tenet confirms that every expected file was really analyzed, instead of trusting the report. Each such check covers one scope and needs its checker pinned. Checks from other tools work as before.
- **The runner starts more reliably on Windows.** It no longer refuses to start because Windows reused an old process number, and it refuses when a program from an earlier run is still going.
- **Clearer wording** about when the runner waits and what to do on a first run.

**To upgrade:** install `@vedprakash-m/tenet@0.4.4`, then run `tenet upgrade` in your repository. If you use the runner, install `@vedprakash-m/tenet-runner@0.4.4` too. There are no migrations. If a 0.4.1 runner was interrupted while saving a result, finish that change with 0.4.1 first.

**Known problems**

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
