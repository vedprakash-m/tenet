import { buildAgentsMd } from "../install/bindings.js";
import { refuseWork } from "../work/diagnostics.js";
import { createWorkCommand, required } from "./work-command.js";

export const buildCommand = createWorkCommand("build", "Render managed agent bindings",
  "build --target agents-md [--check]", ["--target <target>", "--check"], 0, (context) => {
    if (required(context, "--target") !== "agents-md") return refuseWork("TN-USAGE-WORK");
    return buildAgentsMd({ cwd: context.cwd, check: context.options["--check"] === true });
  });
