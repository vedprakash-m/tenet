import { workResume } from "../work/resume.js";
import { createWorkCommand, options } from "./work-command.js";

export const resumeCommand = createWorkCommand("resume", "Reconcile local work effects",
  "resume [--work <work>]", ["--work <work>"], 0, (context) => workResume(options(context)));
