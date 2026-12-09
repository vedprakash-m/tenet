import { workStatus } from "../work/operations.js";
import { createWorkCommand, options } from "./work-command.js";

export const statusCommand = createWorkCommand("status", "Show the current work and next action",
  "status [--work <work>]", ["--work <work>"], 0, (context) =>
    workStatus(options(context)));
