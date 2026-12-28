# Tenet 0.4.8

## What you gain

- **Agents can build your project.** The runner refused an agent's work when it left build output such as `dist/` behind. It now deletes new files that your project's own `.gitignore` covers after each step, and continues. A later step that needs them creates them again.

It still refuses an extra file that Git doesn't ignore, a change to an ignored file that was already there, an ignored file handed in as the result, and a file hidden by an ignore rule the agent added or changed.

## Fixed

- **Upgrades tell you what they left alone.** `tenet upgrade` names each file you edited that the new version changes, so you can update it yourself.
- A second `tenet upgrade` no longer drops a line for `tenet/intent.md` from `.gitattributes`.
- The error for a `tenet.yaml` with a mistake no longer mentions an old test version.

## Known limits

- Tried with invented projects, a stand-in forge and a stand-in agent host. No live GitHub project has been tried.
- Go, Rust, Java, conda and Poetry-only projects, and Python test runners other than pytest, still can't take the careful path.

## Upgrade

```sh
npm install --global @vedprakash-m/tenet@0.4.8
tenet upgrade
```

If you use the runner, install `@vedprakash-m/tenet-runner@0.4.8` too.
