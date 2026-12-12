import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { workInspect } from "../work/operations.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const inspectCommand: CommandSpec = {
  ...commandHelp.inspect,
  async run(context) {
    if (context.args.length) return { findings: [usageFinding("inspect", "positionals are not supported")] };
    return workOutcome(() => workInspect(stringOption(context, "--work"), {
      cwd: context.cwd, now: context.now,
    }));
  },
};
