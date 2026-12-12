import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { taskDone } from "../work/operations.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const taskCommand: CommandSpec = {
  ...commandHelp.task,
  async run(context) {
    const [action, taskId, ...extra] = context.args;
    if (action !== "done" || !taskId || extra.length) {
      return { findings: [usageFinding("task", "expected done <task-id>")] };
    }
    return workOutcome(() => taskDone(stringOption(context, "--work"), taskId, {
      cwd: context.cwd, now: context.now,
    }));
  },
};
