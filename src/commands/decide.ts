import type { CommandContext } from "../core/commands.js";
import { workDecide } from "../work/decisions.js";
import { createWorkCommand, options, required, value } from "./work-command.js";

function reason(context: CommandContext) {
  const text = value(context, "--reason");
  return text ? { reason: text } : {};
}

export const decideCommand = createWorkCommand("decide", "Answer an eligible work decision request",
  "decide <request-id> [--work <work>] --option <option>", ["--work <work>","--option <option>","--reason <text>"], 1, (context) =>
    workDecide({ ...options(context), request: context.args[0] ?? "", option: required(context, "--option"), ...reason(context) }));
