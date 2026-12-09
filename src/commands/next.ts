import { workNext } from "../work/operations.js";
import { createWorkCommand, options } from "./work-command.js";

export const nextCommand = createWorkCommand("next", "Read the next work actions from local records",
  "next [--work <work>]", ["--work <work>"], 0, (context) =>
    workNext(options(context)));
