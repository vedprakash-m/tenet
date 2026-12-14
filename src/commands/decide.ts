import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { workDecide } from "../work/operations.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const decideCommand: CommandSpec = {
  ...commandHelp.decide,
  async run(context) {
    const [request, ...extra] = context.args;
    if (!request || extra.length) return { findings: [usageFinding("decide", "expected <request-id>")] };
    return workOutcome(() => workDecide(
      stringOption(context, "--work"),
      request,
      stringOption(context, "--option", true, "decide") ?? "",
      stringOption(context, "--reason"),
      { cwd: context.cwd, now: context.now },
    ));
  },
};
