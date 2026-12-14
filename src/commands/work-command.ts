import { fail, type Finding } from "../core/output.js";
import type { CommandContext, CommandOutcome } from "../core/commands.js";

export function usageFinding(command: string, detail: string, fix?: string): Finding {
  const help = command === "work" ? "Run tenet --help." : `Run tenet ${command} --help.`;
  return fail("TN-USAGE-WORK", `Invalid tenet ${command} usage: ${detail}.`, fix ?? help);
}

export function stringOption(
  context: CommandContext,
  name: string,
  required = false,
  command = "work",
): string | undefined {
  const value = context.options[name];
  if (value === undefined) {
    if (required) throw usageFinding(command, `${name} is required`);
    return undefined;
  }
  if (typeof value !== "string" || value.length === 0) {
    throw usageFinding(command, `${name} needs one value`);
  }
  return value;
}

export function workOutcome<T>(run: () => Promise<T> | T): Promise<T | CommandOutcome<T>> {
  return Promise.resolve()
    .then(run)
    .catch((error): CommandOutcome<T> => {
      if (error && typeof error === "object" && "code" in error && "severity" in error) {
        return { findings: [error as Finding] };
      }
      throw error;
    });
}
