import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { workLease } from "../work/operations.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const leaseCommand: CommandSpec = {
  ...commandHelp.lease,
  async run(context) {
    if (context.args.length) return { findings: [usageFinding("lease", "positionals are not supported")] };
    const paths = context.options["--paths"];
    const minutes = stringOption(context, "--minutes");
    return workOutcome(() => workLease(stringOption(context, "--work"), {
      ...(paths !== undefined ? { paths: Array.isArray(paths) ? paths : [String(paths)] } : {}),
      ...(minutes !== undefined ? { minutes: Number(minutes) } : {}),
    }, { cwd: context.cwd, now: context.now }));
  },
};
