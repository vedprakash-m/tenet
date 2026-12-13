import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { workClose } from "../work/operations.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const closeCommand: CommandSpec = {
  ...commandHelp.close,
  async run(context) {
    if (context.args.length || context.options["--cancel"] &&
        context.options["--cancel"] !== true) {
      return { findings: [usageFinding("close", "positionals are not supported")] };
    }
    return workOutcome(() => workClose(stringOption(context, "--work"), {
      ...(context.options["--cancel"] === true ? { cancel: true } : {}),
      ...(stringOption(context, "--supersede") ? { supersede: stringOption(context, "--supersede") ?? "" } : {}),
      ...(stringOption(context, "--reason") ? { reason: stringOption(context, "--reason") ?? "" } : {}),
    }, { cwd: context.cwd, now: context.now }));
  },
};
