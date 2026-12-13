import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { workNew } from "../work/operations.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const newCommand: CommandSpec = {
  ...commandHelp.new,
  async run(context) {
    if (context.args.length) return { findings: [usageFinding("new", "positional arguments are not supported")] };
    return workOutcome(() => workNew({
      title: stringOption(context, "--title", true) ?? "",
      type: stringOption(context, "--type", true) ?? "",
      workType: stringOption(context, "--work-type", true) ?? "",
      ...(stringOption(context, "--lane") ? { lane: stringOption(context, "--lane") ?? "" } : {}),
      ...(stringOption(context, "--base") ? { base: stringOption(context, "--base") ?? "" } : {}),
      ...(stringOption(context, "--parent") ? { parent: stringOption(context, "--parent") ?? "" } : {}),
    }, { cwd: context.cwd, now: context.now }));
  },
};
