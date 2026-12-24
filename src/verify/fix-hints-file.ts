// CP-0036 (R-150): hands check fix hints to the `fix` loop through the `findings` input of its repair step.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { confine } from "../core/fs.js";
import type { Policy } from "../policy/index.js";
import { fixHints, type FixHint } from "../reports/fix-hints.js";
import { readHealthReport } from "../reports/health.js";
import type { BundleData } from "./bundle.js";

const source = "check-fix-hints";

/** A findings file holding check hints carries report prose, which is data from the checked code. */
export function holdsCheckFixHints(bytes: Uint8Array): boolean {
  try {
    return (JSON.parse(Buffer.from(bytes).toString("utf8")) as { "x-source"?: unknown } | null)?.["x-source"] === source;
  } catch {
    return false;
  }
}

/**
 * Returns the path written. A findings file that Tenet's checks did not write is left as it is. When a run could
 * not read every static report (`partial`), Tenet's earlier hints are kept: their failures may still stand.
 */
export async function writeFixHints(cwd: string, work: string, found: FixHint[], partial = false): Promise<string | undefined> {
  let hints = found;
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
    let ours: { "x-source"?: unknown; fix_hints?: unknown } | null;
    try { ours = JSON.parse(existing) as typeof ours; } catch { return undefined; }
    if (ours?.["x-source"] !== source) return undefined;
    if (partial && Array.isArray(ours.fix_hints)) {
      const merged = new Map([...hints, ...ours.fix_hints as FixHint[]].map((hint) => [JSON.stringify(hint), hint]));
      hints = [...merged.values()].slice(0, 200);
    }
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
  const partial = data.bundle.checks.some((entry) => {
    const format = policy.checks?.[entry.name]?.report;
    if (format !== "sarif" && format !== "tenet-health-json") return false;
    const bytes = data.files.get(entry.report);
    if (!bytes || entry.outcome === "timeout") return true;
    try {
      const report = readHealthReport(format, bytes);
      return !("coverage" in report && report.coverage.complete);
    } catch {
      return true;
    }
  });
  return writeFixHints(cwd, work, fixHints(reports), partial);
}
