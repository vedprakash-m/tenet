import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { display } from "../work/import-read.js";
import { importSource, type ImportFormat } from "../work/import.js";
import { usageFinding, workOutcome } from "./work-command.js";

export const importCommand: CommandSpec = {
  ...commandHelp.import,
  async run(context) {
    if (context.args.length !== 1) {
      return { findings: [usageFinding("import", "one local source path is required")] };
    }
    const formatValue = context.options["--format"];
    let format: ImportFormat | undefined;
    if (formatValue !== undefined) {
      if (typeof formatValue !== "string" || !["folder", "issues", "pull-requests"].includes(formatValue)) {
        return { findings: [usageFinding("import", "--format must be folder, issues or pull-requests")] };
      }
      format = formatValue as ImportFormat;
    }
    return workOutcome(async () => {
      const value = await importSource(context.cwd, context.args[0] ?? "", {
        format,
        dryRun: context.options["--dry-run"] === true,
        now: context.now,
      });
      if (context.json) return { value };
      const lines = [
        `${value.dry_run ? "Would import" : "Imported"} ${value.imported.length} work item(s); skipped ${value.skipped.length}.`,
        ...value.imported.map((item) => `- ${item.work}: ${item.title}`),
        ...value.skipped.map((item) => `- skipped (${item.reason}): ${display(item.path ?? item.title ?? "")}`),
        ...(value.branch ? [`You are on branch ${display(value.branch)}. The imported packets are not committed.`] : []),
      ];
      return { value: lines.join("\n") };
    });
  },
};
