import type { CommandContext } from "../core/commands.js";
import { workLease } from "../work/operations.js";
import { createWorkCommand, options, value } from "./work-command.js";

function leaseOptions(context: CommandContext) {
  const minutes = value(context, "--minutes");
  const paths = context.options["--paths"];
  return { ...(minutes ? { minutes: Number(minutes) } : {}),
    ...(typeof paths === "string" ? { paths: [paths] } : Array.isArray(paths) ? { paths } : {}) };
}

export const leaseCommand = createWorkCommand("lease", "Record or renew an advisory work lease",
  "lease [--work <work>] [--paths <path>…] [--minutes <n>]", ["--work <work>","--paths <path...>","--minutes <n>"], 0, (context) =>
    workLease({ ...options(context), ...leaseOptions(context) }));
