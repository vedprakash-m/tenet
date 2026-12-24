// CP-0062, turned on by `health.auto_tighten` in the target branch's policy: the automatic limits as a change is judged
// by them, and whether a default-branch run's evidence is complete enough to move them. Without the key nothing here
// runs. The overlay can only make a limit stricter, so it needs no signature check to be read.
import type { Policy } from "../policy/index.js";
import type { HealthBaseline } from "../types/generated.js";
import { rational, type HealthResult } from "./health.js";
import { overlayPath, readOverlay, type Overlay, type OverlayEntry } from "./health-tighten.js";
import type { RecordsStore } from "./records.js";

type Entry = HealthBaseline["entries"][string] & { reset_seq?: number };
export type AutomaticLimits = Overlay | null | "invalid";

export const autoTighten = (policy: Policy): boolean => policy.health?.auto_tighten === true;

/** The active overlay; `undefined` when the project has not turned it on. What cannot be read is `invalid`. */
export async function readAutomaticLimits(records: RecordsStore, policy: Policy): Promise<AutomaticLimits | undefined> {
  if (!autoTighten(policy)) return undefined;
  const read = await records.read([overlayPath]).catch(() => null);
  return read ? readOverlay(read.files[overlayPath]) : "invalid";
}

const identity = (entry: Entry): string =>
  [entry.kind, entry.tool, entry.tool_version, entry.config_digest, entry.scope_digest].join("\n");

function stricter(floor: Entry, automatic: OverlayEntry, direction: "up" | "down" | undefined): Entry | null {
  // A reviewed reset the overlay has not caught up with replaces its entry.
  if (automatic.reset_seq < (floor.reset_seq ?? 0)) return floor;
  if (identity(floor) !== identity(automatic)) return null;
  if (floor.kind === "finding_set" && automatic.kind === "finding_set") {
    return { ...floor, allowed_counts: Object.fromEntries(Object.entries(floor.allowed_counts)
      .map(([fp, count]) => [fp, Math.min(count, automatic.allowed_counts[fp] ?? 0)])) };
  }
  if (floor.kind !== "scalar" || automatic.kind !== "scalar") return null;
  const reviewed = rational(floor);
  const tightened = rational(automatic);
  if (!reviewed || !tightened || !direction) return null;
  const better = (direction === "down" ? -1n : 1n) * (tightened[0] * reviewed[1] - reviewed[0] * tightened[1]) > 0n;
  if (!better) return floor;
  const { value: _value, numerator: _numerator, denominator: _denominator, ...rest } = floor;
  return { ...rest, ...(automatic.numerator !== undefined && automatic.denominator !== undefined
    ? { numerator: automatic.numerator, denominator: automatic.denominator }
    : { value: automatic.value as number }) };
}

/** The stricter of the reviewed and the automatic limit for every key the reviewed baseline defines. */
export function stricterBaseline(floor: HealthBaseline, overlay: Overlay | null, policy: Policy):
  { baseline: HealthBaseline; incomparable: string[] } {
  const incomparable: string[] = [];
  const entries = Object.fromEntries(Object.entries(floor.entries as Record<string, Entry>).map(([key, entry]) => {
    const automatic = overlay?.entries[key];
    if (!automatic) return [key, entry];
    const indicator = policy.health?.indicators[entry.indicator];
    const result = stricter(entry, automatic, indicator?.kind === "scalar" ? indicator.direction : undefined);
    if (!result) incomparable.push(key);
    return [key, result ?? entry];
  }));
  return { baseline: { ...floor, entries } as HealthBaseline, incomparable: incomparable.sort() };
}

/**
 * B4's "complete evidence" for a default-branch run: every health report is complete and proved, checks and tests
 * passed, and no rule blocks except `acceptance-passed`, which has no subject outside a pull request. The caller adds
 * "nothing is degraded" when it writes, because recording can still degrade the run.
 */
export function evidenceComplete(input: {
  available: boolean;
  reports: boolean;
  failedTests: number;
  checks: readonly { outcome: string; exit_code?: number | null }[];
  results: readonly HealthResult[];
  rules: readonly { rule: string; would_block: boolean }[];
}): boolean {
  return input.available && input.reports && !input.failedTests &&
    input.checks.every((check) => check.outcome === "success") &&
    input.results.every((result) => result.status !== "unknown" && !result.coverage_unverified) &&
    input.rules.every((rule) => !rule.would_block || rule.rule === "acceptance-passed");
}
