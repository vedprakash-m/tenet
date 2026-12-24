// CP-0036 (R-150): hands check fix hints to the `fix` loop through the `findings` input of its repair step.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { confine } from "../core/fs.js";
import type { Policy } from "../policy/index.js";
import { fixHints, type FixHint } from "../reports/fix-hints.js";
import type { BundleData } from "./bundle.js";

const source = "check-fix-hints";

/** Returns the path written. A findings file that Tenet's checks did not write is left as it is. */
export async function writeFixHints(cwd: string, work: string, hints: FixHint[]): Promise<string | undefined> {
  const relative = `.tenet/runs/${work}/findings.json`;
  const file = await confine(relative, cwd);
  let existing: string | undefined;
  try {
    existing = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (existing === undefined) {
    if (!hints.length) return undefined;
  } else {
    let owner: unknown;
    try { owner = (JSON.parse(existing) as { "x-source"?: unknown } | null)?.["x-source"]; } catch { return undefined; }
    if (owner !== source) return undefined;
  }
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify({ schema_version: 1, "x-source": source, fix_hints: hints }, null, 2)}\n`);
  return relative;
}

export async function recordFixHints(cwd: string, work: string, policy: Policy, data: BundleData): Promise<string | undefined> {
  const reports = data.bundle.checks.flatMap((entry) => {
    const bytes = data.files.get(entry.report);
    const format = policy.checks?.[entry.name]?.report;
    return bytes && format ? [{ format, bytes }] : [];
  });
  return writeFixHints(cwd, work, fixHints(reports));
}
