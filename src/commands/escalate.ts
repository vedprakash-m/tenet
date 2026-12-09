import { workEscalate } from "../work/decisions.js";
import { createWorkCommand, options, required } from "./work-command.js";

export const escalateCommand = createWorkCommand("escalate", "Record a local work escalation",
  "escalate [--work <work>] --reason <text>", ["--work <work>","--reason <text>"], 0, (context) =>
    workEscalate({ ...options(context), reason: required(context, "--reason") }));
