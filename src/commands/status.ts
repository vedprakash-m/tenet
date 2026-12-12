import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { workStatus } from "../work/operations.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const statusCommand: CommandSpec = {
  ...commandHelp.status,
  async run(context) {
    if (context.args.length) return { findings: [usageFinding("status", "positionals are not supported")] };
    return workOutcome(() => workStatus(stringOption(context, "--work"), {
      cwd: context.cwd, now: context.now,
    }));
  },
};
