import { commandHelp } from "../core/cli-help.js";
import { message } from "../core/messages.js";
import { fail, type Finding } from "../core/output.js";
import type { CommandSpec } from "./../core/commands.js";
import { workMove } from "../work/records.js";

function usageFinding(detail: string): Finding {
  return fail("TN-USAGE-WORK", message("TN-USAGE-WORK", { command: "move", detail }).message,
    "Run `tenet move --work <work> --to <station> [--reason <text>]`.");
}

export const moveCommand: CommandSpec = {
  ...commandHelp.move,
  async run(context) {
    const requested = context.options["--work"];
    const target = context.options["--to"];
    const reason = context.options["--reason"];
    if (context.args.length > 0 || requested !== undefined && typeof requested !== "string" ||
        typeof target !== "string" || reason !== undefined && typeof reason !== "string") {
      return { findings: [usageFinding("expected --to and optional --work/--reason")] };
    }
    try {
      const moved = await workMove(
        typeof requested === "string" ? requested : undefined,
        target,
        typeof reason === "string" ? reason : undefined,
        { cwd: context.cwd, now: context.now },
      );
      return { result: moved.result, findings: moved.findings };
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && "severity" in error) {
        return { findings: [error as Finding] };
      }
      throw error;
    }
  },
};
