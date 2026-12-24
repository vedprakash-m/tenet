import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { reviewQueue, reviewQueueText } from "../views/review-queue.js";
import { workStatus } from "../work/operations.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const statusCommand: CommandSpec = {
  ...commandHelp.status,
  async run(context) {
    if (context.args.length) return { findings: [usageFinding("status", "positionals are not supported")] };
    if (context.options["--reviews"] === true) {
      return workOutcome(async () => {
        const queue = await reviewQueue(context.cwd, context.now());
        if (context.json) return { result: queue };
        context.stdout.write(reviewQueueText(queue));
        return { result: null };
      });
    }
    return workOutcome(() => workStatus(stringOption(context, "--work"), {
      cwd: context.cwd, now: context.now,
    }));
  },
};
