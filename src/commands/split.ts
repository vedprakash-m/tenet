import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { message } from "../core/messages.js";
import { fail } from "../core/output.js";
import { split } from "../specs/split.js";
import path from "node:path";

function usage(detail: string) {
  const words = message("TN-USAGE-SPLIT", { command: "split", detail: detail.replace(/\.$/, "") });
  return fail("TN-USAGE-SPLIT", words.message, words.fix);
}

export const splitCommand: CommandSpec = {
  ...commandHelp.split,
  async run(context) {
    const [document, section] = context.args;
    if (!document || !section || context.args.length !== 2) {
      throw usage("expected <document> <section>");
    }
    try {
      return { result: await split(document, section, context.cwd) };
    } catch (error) {
      if (error instanceof RangeError &&
          (error.message.startsWith("Section ") || error.message.startsWith("Split document path") ||
            error.message.startsWith("document "))) {
        throw usage(error.message);
      }
      if (error && typeof error === "object" && "code" in error && error.code === "TN-PATH-ESCAPE" &&
          error instanceof Error && error.message.endsWith(`: ${document}`)) {
        throw usage(`document ${document} is outside the repository`);
      }
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT" &&
          "path" in error && typeof error.path === "string" &&
          path.resolve(error.path) === path.resolve(context.cwd, ...document.replaceAll("\\", "/").split("/"))) {
        throw usage(`document ${document} was not found`);
      }
      throw error;
    }
  },
};
