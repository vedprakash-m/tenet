import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { workResult } from "../work/assignments.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const resultCommand: CommandSpec = {
  ...commandHelp.result,
  async run(context) {
    const [filename, ...extra] = context.args;
    if (!filename || extra.length) return { findings: [usageFinding("result", "expected <result-file>")] };
    return workOutcome(() => workResult(stringOption(context, "--work"), filename, {
      cwd: context.cwd, now: context.now,
    }));
  },
};
