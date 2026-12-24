import { commandHelp } from "../core/cli-help.js";
import type { CommandContext, CommandSpec } from "../core/commands.js";
import { intakeStatus, type IntakeStatus } from "../work/intake-dispositions.js";
import { workIntake } from "../work/operations.js";
import { stringOption, usageFinding, workOutcome } from "./work-command.js";

function supersedes(context: CommandContext): string[] {
  const value = context.options["--supersedes"];
  return value === undefined || typeof value === "boolean" ? [] : Array.isArray(value) ? value : [value];
}

function report(context: CommandContext, status: IntakeStatus): void {
  const effective = status.effective;
  const lines = [`${status.request}: ${status.state}`];
  if (effective) lines.push(`  ${effective.data.reason} (${effective.by}, ${effective.time}; event ${effective.id})`);
  if (status.state === "conflict") lines.push(`  competing events: ${status.heads.join(" ")}`);
  if (status.default_branch) {
    lines.push("  the default branch is not known here, so no decision is shown as effective; " +
      "run git remote set-head origin <branch>");
    if (status.heads.length) lines.push(`  recorded events: ${status.heads.join(" ")}`);
  }
  if (status.other_requests) {
    lines.push("  a decision for this source exists under another request ID; the repository address may have changed: " +
      status.other_requests.join(" "));
  }
  if (status.draft) {
    lines.push(`  draft ${status.draft.disposition} (event ${status.draft.id}): it does not count until it is merged into the default branch` +
      (status.draft.conflicts ? `; it conflicts with the other records, so name them all: ${status.heads.join(" ")}` : ""));
  }
  if (!context.quiet) context.stdout.write(lines.join("\n") + "\n");
}

export const intakeCommand: CommandSpec = {
  ...commandHelp.intake,
  async run(context) {
    if (context.args.length) return { findings: [usageFinding("intake", "positional arguments are not supported")] };
    return workOutcome(async () => {
      const source = stringOption(context, "--source", true, "intake") ?? "";
      if (context.options["--show"] === true) {
        const extra = Object.keys(context.options).filter((name) => name !== "--source" && name !== "--show");
        if (extra.length) throw usageFinding("intake", `--show takes only --source, not ${extra.join(", ")}`);
        const status = await intakeStatus(context.cwd, source);
        if (context.json) return { result: status };
        report(context, status);
        return { result: null };
      }
      const work = stringOption(context, "--work", false, "intake");
      const resolution = stringOption(context, "--resolution", false, "intake");
      const reviewAfter = stringOption(context, "--review-after", false, "intake");
      const recorded = await workIntake({
        source,
        disposition: stringOption(context, "--disposition", true, "intake") ?? "",
        reason: stringOption(context, "--reason", true, "intake") ?? "",
        supersedes: supersedes(context),
        ...(work === undefined ? {} : { work }),
        ...(resolution === undefined ? {} : { resolution }),
        ...(reviewAfter === undefined ? {} : { reviewAfter }),
      }, { cwd: context.cwd, now: context.now });
      if (context.json) return recorded;
      report(context, recorded.result);
      if (recorded.result.state === "pending" && !recorded.result.events.length && !recorded.findings.length && !context.quiet) {
        context.stdout.write(`  Nothing was recorded: ${work} does not exist yet. ` +
          `Run tenet new --request ${recorded.result.request}, then run this command again.\n`);
      }
      return { result: null, findings: recorded.findings };
    });
  },
};
