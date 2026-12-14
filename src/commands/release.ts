import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { workRelease } from "../work/operations.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const releaseCommand: CommandSpec = {
  ...commandHelp.release,
  async run(context) {
    const [lease, ...extra] = context.args;
    if (!lease || extra.length) return { findings: [usageFinding("release", "expected <lease-id>")] };
    return workOutcome(() => workRelease(stringOption(context, "--work"), lease, {
      cwd: context.cwd, now: context.now,
    }));
  },
};
