import { recordRun } from "../work/run.js";
import { createWorkCommand, options, required } from "./work-command.js";

export const recordCommand = createWorkCommand("record", "Record a typed local run observation",
  "record --run <file> [--work <work>]", ["--work <work>","--run <file>"], 0, (context) =>
    recordRun({ ...options(context), file: required(context, "--run") }));
