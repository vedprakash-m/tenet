import { stat } from "node:fs/promises";
import path from "node:path";
import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { workResult } from "../work/assignments.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const resultCommand: CommandSpec = {
  ...commandHelp.result,
  async run(context) {
    const [filename, ...extra] = context.args;
    if (!filename || extra.length) return { findings: [usageFinding("result", "expected <result-file>")] };
    const resolved = path.resolve(context.cwd, filename);
    try {
      const info = await stat(resolved);
      if (!info.isFile()) {
        return {
          findings: [usageFinding("result", `result file ${filename} is not a file`, "Pass a readable JSON step result file.")],
        };
      }
    } catch {
      return {
        findings: [usageFinding("result", `result file ${filename} cannot be read`, "Pass a readable JSON step result file.")],
      };
    }
    return workOutcome(() => workResult(stringOption(context, "--work"), resolved, {
      cwd: context.cwd, now: context.now,
    }).catch((error: unknown) => {
      if (error && typeof error === "object" && (error as { code?: unknown }).code === "TN-PATH-ESCAPE") {
        throw usageFinding("result", `result file ${filename} is outside the repository`, "Put the step result file inside the repository.");
      }
      throw error;
    }));
  },
};
