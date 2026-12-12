import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { workResume } from "../work/operations.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const resumeCommand: CommandSpec = {
  ...commandHelp.resume,
  async run(context) {
    if (context.args.length) return { findings: [usageFinding("resume", "positionals are not supported")] };
    return workOutcome(() => workResume(stringOption(context, "--work"), {
      cwd: context.cwd, now: context.now,
    }));
  },
};
