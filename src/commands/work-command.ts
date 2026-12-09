import type { CommandContext, CommandSpec } from "../core/commands.js";
import { WorkIssue, refuseWork } from "../work/diagnostics.js";
import type { WorkOptions } from "../work/store.js";

export function value(context: CommandContext, flag: string): string | undefined {
  const option = context.options[flag];
  if (option !== undefined && (typeof option !== "string" || !option.length)) return refuseWork("TN-USAGE-WORK");
  return option;
}

export function required(context: CommandContext, flag: string): string {
  return value(context, flag) ?? refuseWork("TN-USAGE-WORK");
}

export function options(context: CommandContext): WorkOptions {
  const work = value(context, "--work");
  return { cwd: context.cwd, now: context.now, stdin: context.stdin, stdout: context.stdout, ...(work ? { work } : {}) };
}

export function createWorkCommand(name: string, description: string, usage: string, flags: string[],
  args: number, execute: (context: CommandContext) => unknown | Promise<unknown>): CommandSpec {
  return {
    name, description, usage: "tenet " + usage, options: flags, network: false,
    async run(context) {
      try {
        if (context.args.length !== args) return refuseWork("TN-USAGE-WORK");
        return await execute(context);
      } catch (error) {
        if (error instanceof WorkIssue) return { result: null, findings: [error.finding], exitCode: error.exit };
        throw error;
      }
    },
  };
}
