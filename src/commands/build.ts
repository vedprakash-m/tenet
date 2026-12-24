import { readdir } from "node:fs/promises";
import path from "node:path";
import { buildAgentsMd } from "../bindings/agents-md.js";
import { runClaudeCodeBuild } from "./build-claude-code.js";
import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

async function projectSkillFallbacks(cwd: string): Promise<string[]> {
  const directory = path.join(cwd, ".tenet", "skills");
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => `.tenet/skills/${entry.name}/SKILL.md`)
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export const buildCommand: CommandSpec = {
  ...commandHelp.build,
  async run(context) {
    const target = stringOption(context, "--target");
    if (!context.args.length && target === "claude-code") return runClaudeCodeBuild(context);
    if (context.options["--remove"] === true) {
      return { findings: [usageFinding("build", "--remove works only with --target claude-code")] };
    }
    if (context.args.length || target !== "agents-md") {
      return { findings: [usageFinding("build", "expected --target agents-md or claude-code")] };
    }
    return workOutcome(async () => {
      const result = await buildAgentsMd({
        cwd: context.cwd,
        check: context.options["--check"] === true,
      });
      const fallbackFindings = (await projectSkillFallbacks(context.cwd))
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
