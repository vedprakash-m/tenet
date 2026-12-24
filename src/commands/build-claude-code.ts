import { buildClaudeCode } from "../bindings/claude-code.js";
import type { CommandContext } from "../core/commands.js";
import { workOutcome } from "./work-command.js";

export function runClaudeCodeBuild(context: CommandContext) {
  return workOutcome(async () => {
    const check = context.options["--check"] === true;
    const result = await buildClaudeCode({
      cwd: context.cwd,
      check,
      remove: context.options["--remove"] === true,
    });
    if (!context.json) for (const notice of result.notices) context.stderr.write(`${notice}\n`);
    const drift = [...(check ? result.wrote : []), ...result.collisions];
    return {
      result,
      findings: drift.length
        ? [{
            code: "TN-KIT-EDITED",
            severity: check ? "error" as const : "advise" as const,
            rule: null,
            file: drift[0] ?? null,
            line: null,
            message: check
              ? "Managed host binding files have drifted."
              : "A file that Tenet did not write was left as it is.",
            fix: "Run tenet build --target claude-code, or resolve the reported collision.",
          }]
        : [],
    };
  });
}
