import type { CommandContext } from "../core/commands.js";
import { workResolve } from "../work/decisions.js";
import { createWorkCommand, options, required, value } from "./work-command.js";

function reason(context: CommandContext) {
  const text = value(context, "--reason");
  return text ? { reason: text } : {};
}

export const resolveCommand = createWorkCommand("resolve", "Request a resolution for a work conflict",
  "resolve [--work <work>] --keep <event-id>", ["--work <work>","--keep <event-id>","--reason <text>"], 0, (context) =>
    workResolve({ ...options(context), keep: required(context, "--keep"), ...reason(context) }));
