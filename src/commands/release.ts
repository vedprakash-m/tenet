import { workRelease } from "../work/operations.js";
import { createWorkCommand, options } from "./work-command.js";

export const releaseCommand = createWorkCommand("release", "Release an advisory lease by take ID",
  "release <lease-id> [--work <work>]", ["--work <work>"], 1, (context) =>
    workRelease({ ...options(context), lease: context.args[0] ?? "" }));
