import { workInspect } from "../work/operations.js";
import { createWorkCommand, options } from "./work-command.js";

export const inspectCommand = createWorkCommand("inspect", "Read the work stream and local run observations",
  "inspect [--work <work>]", ["--work <work>"], 0, (context) =>
    workInspect(options(context)));
