# Tenet 0.4.7

## What you gain

- **Careful changes in Python projects.** Before an agent builds, Tenet proves that the new tests fail without the change. That proof now works with pytest, in the environment your project already has, including editable installs and `uv`. It installs nothing.
- **A Python test check that works from the start.** `tenet init` now makes sure pytest is installed where the check looks for it, also when your project has no `test` extra or uses `uv`.

## Fixed

- **The runner stopped too early.** In 0.4.3 to 0.4.6, a careful change stopped after its tests were pinned, and the runner wrongly said it was waiting for approval. It now goes on to the build by itself. This affected every project, not only Python.
- **Agents can run your tests.** The runner refused an agent's work when its test run left a report or a Python cache behind. It now clears these before and after each step.
- **Clearer stops.** If the new tests can't be shown to fail without the change, Tenet says so and names the next step.

## Known limits

- Tried with invented projects, a stand-in forge and a stand-in agent host. No live GitHub project has been tried.
- Go, Rust, Java, conda and Poetry-only projects, and Python test runners other than pytest, still can't take the careful path.
- If your Python environment is missing or doesn't fit the code without the change, the careful path stops and says what to do.
- If an agent leaves other files outside its results, such as build output in `dist/` or a coverage folder, the runner still refuses its work, even when Git ignores them.
- A `tenet.yaml` you already have is not changed. If its Python check fails with "No module named pytest", copy the setup from [getting started](../../../docs/getting-started.md).

## Upgrade

```sh
npm install --global @vedprakash-m/tenet@0.4.7
tenet upgrade
```

If you use the runner, install `@vedprakash-m/tenet-runner@0.4.7` too.
