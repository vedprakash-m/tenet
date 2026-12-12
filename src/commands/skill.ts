import { skillList } from "../bindings/agents-md.js";
import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const skillCommand: CommandSpec = {
  ...commandHelp.skill,
  async run(context) {
    const [action, ...extra] = context.args;
    if (action !== "list" || extra.length) {
      return { findings: [usageFinding("skill", "expected list [--host <host>]")] };
    }
    const host = stringOption(context, "--host");
    return workOutcome(async () => {
      return {
        result: await skillList({ cwd: context.cwd, ...(host ? { host } : {}) }),
        findings: [],
      };
    });
  },
};
