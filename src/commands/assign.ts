import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { workAssign } from "../work/assignments.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const assignCommand: CommandSpec = {
  ...commandHelp.assign,
  async run(context) {
    if (context.args.length) return { findings: [usageFinding("assign", "positionals are not supported")] };
    const attempt = stringOption(context, "--attempt");
    return workOutcome(() => workAssign(stringOption(context, "--work"), {
      step: stringOption(context, "--step", true, "assign") ?? "",
      ...(attempt !== undefined ? { attempt: Number(attempt) } : {}),
    }, { cwd: context.cwd, now: context.now }));
  },
};
