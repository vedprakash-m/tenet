import { refuseWork } from "../work/diagnostics.js";
import { taskDone } from "../work/operations.js";
import { createWorkCommand, options } from "./work-command.js";

export const taskCommand = createWorkCommand("task", "Record task completion",
  "task done <task-id> [--work <work>]", ["--work <work>"], 2, (context) =>
    context.args[0] === "done" && context.args[1] ? taskDone({ ...options(context), task: context.args[1] }) : refuseWork("TN-USAGE-WORK"));
