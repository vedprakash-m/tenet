import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { workNext } from "../work/operations.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const nextCommand: CommandSpec = {
  ...commandHelp.next,
  async run(context) {
    if (context.args.length) return { findings: [usageFinding("next", "positionals are not supported")] };
    return workOutcome(() => workNext(stringOption(context, "--work"), {
      cwd: context.cwd, now: context.now,
    }));
  },
};
