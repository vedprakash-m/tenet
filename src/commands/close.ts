import type { CommandContext } from "../core/commands.js";
import { refuseWork } from "../work/diagnostics.js";
import { workClose } from "../work/operations.js";
import { createWorkCommand, options, value } from "./work-command.js";

function reason(context: CommandContext) {
  const text = value(context, "--reason");
  return text ? { reason: text } : {};
}

function superseded(context: CommandContext) {
  const supersede = value(context, "--supersede");
  if (supersede && context.options["--cancel"]) return refuseWork("TN-USAGE-WORK");
  return supersede ? { supersede } : {};
}

export const closeCommand = createWorkCommand("close", "Close work using recorded exit evaluations",
  "close [--work <work>]", ["--work <work>","--cancel","--supersede <work>","--reason <text>"], 0, (context) =>
    workClose({ ...options(context), cancel: context.options["--cancel"] === true,
    ...reason(context), ...superseded(context) }));
