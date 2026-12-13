import { buildAgentsMd } from "../bindings/agents-md.js";
import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

export const buildCommand: CommandSpec = {
  ...commandHelp.build,
  async run(context) {
    if (context.args.length || stringOption(context, "--target") !== "agents-md") {
      return { findings: [usageFinding("build", "expected --target agents-md")] };
    }
    return workOutcome(async () => {
      const result = await buildAgentsMd({
        cwd: context.cwd,
        check: context.options["--check"] === true,
      });
      const fallbackFindings = result.collisions
        .filter((file) => /^\.tenet\/skills\/[^/]+\/SKILL\.md$/.test(file))
        .map((file) => ({
          code: "TN-KIT-EDITED",
          severity: "advise" as const,
          rule: "R2-D11.6",
          file,
          line: null,
          message: "The project skill override was not used because no pinned-skill check exists; the kit skill was rendered.",
          fix: "Remove the project override, or wait until a pinned-skill check can select it.",
        }));
      return {
        result,
        findings: [
          ...(context.options["--check"] === true &&
            (result.wrote.length > 0 || result.collisions.length > 0)
            ? [{
                code: "TN-KIT-EDITED",
                severity: "error" as const,
                rule: null,
                file: result.wrote[0] ?? result.collisions[0] ?? null,
                line: null,
                message: "Managed host binding files have drifted.",
                fix: "Run tenet build --target agents-md, or resolve the reported collision.",
              }]
            : []),
          ...fallbackFindings,
        ],
      };
    });
  },
};
