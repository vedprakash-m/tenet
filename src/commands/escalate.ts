import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { workEscalate } from "../work/operations.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const escalateCommand: CommandSpec = {
  ...commandHelp.escalate,
  async run(context) {
    if (context.args.length) return { findings: [usageFinding("escalate", "positionals are not supported")] };
    return workOutcome(() => workEscalate(
      stringOption(context, "--work"),
      stringOption(context, "--reason", true, "escalate") ?? "",
      stringOption(context, "--trigger"),
      { cwd: context.cwd, now: context.now },
    ));
  },
};
