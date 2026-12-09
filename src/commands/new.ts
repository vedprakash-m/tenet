import type { CommandContext } from "../core/commands.js";
import { workNew } from "../work/create.js";
import { createWorkCommand, options, required, value } from "./work-command.js";

function optional(context: CommandContext) {
  const lane = value(context, "--lane");
  const base = value(context, "--base");
  const parent = value(context, "--parent");
  return { ...(lane ? { lane } : {}), ...(base ? { base } : {}), ...(parent ? { parent } : {}) };
}

export const newCommand = createWorkCommand("new", "Prepare a work branch and packet",
  "new --title <text> --type <type> --work-type <work-type>", ["--title <text>","--type <type>","--work-type <kind>","--lane <lane>","--base <branch>","--parent <work>"], 0, (context) =>
    workNew({ ...options(context), title: required(context, "--title"), type: required(context, "--type"),
    workType: required(context, "--work-type"), ...optional(context) }));
