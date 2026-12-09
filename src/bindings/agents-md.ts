import { readFile } from "node:fs/promises";
import path from "node:path";

export function templateBody(source: string, bindings: Record<string, string>): string {
  let output = source;
  for (const [name, value] of Object.entries(bindings)) {
    output = output.replaceAll("{" + name + "}", value);
  }
  const marker = "<!-- tenet:end -->";
  const end = output.indexOf(marker);
  return (end >= 0 ? output.slice(0, end + marker.length) : output.trimEnd()) + "\n";
}

// Depends on unapproved #151 D11. Init and build render the same managed block.
export async function renderAgentsBlock(kitPath: string, version: string, tagging: string): Promise<string> {
  const template = await readFile(path.join(kitPath, "templates", "agents-block.md"), "utf8");
  const workingRules = (await readFile(path.join(kitPath, "practices", "default.md"), "utf8")).trimEnd();
  return templateBody(template, {
    version,
    "documents with their levels": [
      "tenet/intent.md (L1) for one-file projects", "tenet/vision.md (L0)", "tenet/specs/prd.md (L1)",
      "tenet/specs/tech-spec.md (L2)", "tenet/specs/ux-spec.md (L2)", "tenet/specs/plan.md (L2)",
    ].join(", "),
    prefix: "R",
    "tagging line for the detected runner": tagging,
    "L0–L2 documents": "the L0–L2 documents listed above",
    records: "tenet",
    "working rules": workingRules,
  });
}
