// CP-0036 (R-150): the `rule_id`, `path` and `hint` a static report offers the `fix` loop. The text comes from a
// report the checked code produced, so it is bounded and stripped of control characters.

import { readHealthReport, type HealthFinding } from "./health.js";

export type FixHint = { rule_id: string; path: string; hint: string };

const maximum = 200;
const longest = 500;

function clean(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.slice(0, longest * 4).replace(/[\s\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g, " ").trim();
}

export function fixHints(reports: Array<{ format: string; bytes: Uint8Array }>): FixHint[] {
  const hints = new Map<string, FixHint>();
  for (const { format, bytes } of reports) {
    if (format !== "sarif" && format !== "tenet-health-json") continue;
    let findings: HealthFinding[];
    try {
      const report = readHealthReport(format, bytes);
      if (report.format !== "sarif" && report.format !== "tenet-health-json") continue;
      findings = [...report.findings, ...report.entries.flatMap((entry) => entry.kind === "finding_set" ? entry.findings : [])];
    } catch {
      continue; // The ratchet reports a report it cannot admit.
    }
    for (const finding of findings) {
      const rule = clean(finding.rule_id);
      const hint = clean(finding.hint ?? "").slice(0, longest);
      // A shortened rule or path would name something else, so an oversized one is dropped.
      if (!rule || !hint || rule.length > longest || finding.file.length > longest || clean(finding.file) !== finding.file) continue;
      const value = { rule_id: rule, path: finding.file, hint };
      hints.set(JSON.stringify([value.path, value.rule_id, value.hint]), value);
    }
  }
  return [...hints].sort(([left], [right]) => Buffer.compare(Buffer.from(left), Buffer.from(right)))
    .slice(0, maximum).map(([, value]) => value);
}
