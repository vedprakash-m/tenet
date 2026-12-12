import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { recordPinTests } from "../work/assignments.js";
import { recordRun } from "../work/operations.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const recordCommand: CommandSpec = {
  ...commandHelp.record,
  async run(context) {
    if (context.args.length) return { findings: [usageFinding("record", "positionals are not supported")] };
    const runFile = stringOption(context, "--run");
    const pin = context.options["--pin-tests"] === true;
    if (pin === (runFile !== undefined)) {
      return { findings: [usageFinding("record", "choose exactly one of --pin-tests or --run")] };
    }
    return workOutcome(() => pin
      ? recordPinTests(stringOption(context, "--work"), { cwd: context.cwd, now: context.now })
      : recordRun(stringOption(context, "--work"), runFile ?? "", { cwd: context.cwd, now: context.now }));
  },
};
