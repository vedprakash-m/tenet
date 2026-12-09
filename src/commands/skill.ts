import { refuseWork } from "../work/diagnostics.js";
import { skillList } from "../work/skills.js";
import { createWorkCommand, options, value } from "./work-command.js";

export const skillCommand = createWorkCommand("skill", "List available kit and project skills",
  "skill list [--host <host>]", ["--host <host>"], 1, (context) => {
    if (context.args[0] !== "list") return refuseWork("TN-USAGE-WORK");
    const host = value(context, "--host");
    return skillList({ ...options(context), ...(host ? { host } : {}) });
  });
