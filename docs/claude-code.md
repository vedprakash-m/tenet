# Claude Code binding (optional)

Tenet requires no particular tool. This is one optional target for projects that use Claude Code.

```
tenet build --target claude-code            # install or update
tenet build --target claude-code --check    # report drift, write nothing
tenet build --target claude-code --remove   # take it out
```

It adds Tenet agents under `.claude/agents/`, the kit skills under `.claude/skills/`, a hook program
under `.claude/hooks/` and one `PreToolUse` entry in `.claude/settings.json`. It records what it wrote
in `.tenet/claude-code.json`. Run it again after you change `protect` in `tenet.yaml` or upgrade Tenet.

## What is enforced and what is advice

| Capability | Level |
|---|---|
| File tools (`Edit`, `MultiEdit`, `NotebookEdit`, `Write`) writing a protected path | enforced by the hook |
| Shell commands (Bash, PowerShell) writing a protected path | **not checked** |
| MCP tools writing a protected path | **not checked** |
| Each agent's tool list | enforced by the host |
| Which paths an agent may read or write | advice only |
| Skills and `CLAUDE.md` | advice only |

The command prints the same table for your project. The pull request check on protected paths is the
backstop for everything the hook does not see.

Protected paths are the built-in list, your `protect` list, the hook's own files, and
`.claude/settings.json` and `.claude/settings.local.json`. To edit those, do it yourself, not through the agent.

## Your own files

A file that Tenet did not write is never replaced; it is reported as a collision. Your other settings
and hooks are kept. If your settings file is not valid JSON, nothing is written. `--remove` restores
the earlier settings bytes when you have not changed the file since. A change of line endings alone,
which Git makes on Windows, does not count as a change. Otherwise it cuts only the Tenet entry out of
your text and leaves every other byte; if it cannot do that safely, it writes the JSON out again and
says so in one line. Files you have edited are kept.
The record keeps a copy of the earlier settings file, so do not keep secrets in `.claude/settings.json`.
`tenet remove` does not remove this binding; use `--remove`.

## Limits

- The hook needs `node` on `PATH`.
- Refusing when the hook cannot start relies on `onFailure`, which needs Claude Code 2.1.295 or later.
- `disableAllHooks` or managed settings can turn hooks off. Only the project's two settings files are checked.
- The hook is tested with the documented hook input. A refused write in a real Claude Code session has not yet been run.

Formats: <https://code.claude.com/docs/en/hooks> and <https://code.claude.com/docs/en/sub-agents>.
