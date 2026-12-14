import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { workResolve } from "../work/operations.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const resolveCommand: CommandSpec = {
  ...commandHelp.resolve,
  async run(context) {
    if (context.args.length) return { findings: [usageFinding("resolve", "positionals are not supported")] };
    return workOutcome(() => workResolve(
      stringOption(context, "--work"),
      stringOption(context, "--keep", true, "resolve") ?? "",
      stringOption(context, "--reason"),
      { cwd: context.cwd, now: context.now },
    ));
  },
};
