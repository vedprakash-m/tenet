import type { CommandContext } from "../core/commands.js";
import { workMove } from "../work/operations.js";
import { createWorkCommand, options, required, value } from "./work-command.js";

function reason(context: CommandContext) {
  const text = value(context, "--reason");
  return text ? { reason: text } : {};
}

export const moveCommand = createWorkCommand("move", "Move a work item along a local pack edge",
  "move [--work <work>] --to <station>", ["--work <work>","--to <station>","--reason <text>"], 0, (context) =>
    workMove({ ...options(context), to: required(context, "--to"), ...reason(context) }));
