import { jcs, sha256 } from "../core/hash.js";

/** R-140 and R-155: one intent over a fixed target set. Pure: nothing here records or starts work. */
export type TargetSnapshot = { targets: readonly string[]; digest: string };

export type CampaignChild = {
  work: string;
  target: string;
  /** The child passed its own verification. Nothing else takes a target out of `unresolved`. */
  verified: boolean;
  by_hand: boolean;
  failed: boolean;
  cost?: { value: number | null; unit: string | null; source: string | null; status: string } | undefined;
};

export type Campaign = {
  id: string;
  title: string;
  snapshot: TargetSnapshot;
  excluded?: readonly { target: string; reason: string }[];
  stop?: { failed: number } | undefined;
  children: readonly CampaignChild[];
};

export type CampaignCounts = {
  total: number; automated: number; by_hand: number; unresolved: number; excluded: number;
};

export type OutcomeCost = {
  value: number | null; unit: string | null; source: string | null;
  status: "known" | "estimated" | "unavailable";
};

export type CampaignRow = {
  id: string; title: string; read_only: true;
  counts: CampaignCounts; halted: boolean; cost_per_outcome: OutcomeCost;
};

function digest(targets: readonly string[]): string {
  return `sha256:${sha256(Buffer.from(jcs([...targets])))}`;
}

/** Taken once, when the campaign starts. */
export function snapshotTargets(targets: readonly string[]): TargetSnapshot {
  const unique = [...new Set(targets)].sort();
  return { targets: unique, digest: digest(unique) };
}

function fixedTargets(campaign: Campaign): readonly string[] {
  const { targets, digest: recorded } = campaign.snapshot;
  if (new Set(targets).size !== targets.length || digest(targets) !== recorded) {
    throw new Error(`Campaign ${campaign.id}: the target set is not the one it started with.`);
  }
  return targets;
}

/** The four counts add up to `total`; `outside` names children's targets that were never in the set. */
export function campaignCounts(campaign: Campaign): CampaignCounts & { outside: string[] } {
  const targets = fixedTargets(campaign);
  const excluded = new Set((campaign.excluded ?? []).map((entry) => entry.target));
  const counts = { total: targets.length, automated: 0, by_hand: 0, unresolved: 0, excluded: 0 };
  for (const target of targets) {
    const verified = campaign.children.filter((child) => child.target === target && child.verified);
    if (excluded.has(target)) counts.excluded += 1;
    else if (!verified.length) counts.unresolved += 1;
    else if (verified.some((child) => child.by_hand)) counts.by_hand += 1;
    else counts.automated += 1;
  }
  const outside = [...new Set(campaign.children.map((child) => child.target)
    .filter((target) => !targets.includes(target)))].sort();
  return { ...counts, outside };
}

/** Halted: as many targets as the threshold have a failed child and none verified. */
export function campaignHalted(campaign: Campaign): boolean {
  if (!campaign.stop) return false;
  // A threshold nobody can reach, or one already reached by nothing, is a mistake: stop rather than guess.
  if (!Number.isSafeInteger(campaign.stop.failed) || campaign.stop.failed < 1) return true;
  const excluded = new Set((campaign.excluded ?? []).map((entry) => entry.target));
  const failed = fixedTargets(campaign).filter((target) => {
    const children = campaign.children.filter((child) => child.target === target);
    return !excluded.has(target) && children.some((child) => child.failed) &&
      !children.some((child) => child.verified);
  });
  return failed.length >= campaign.stop.failed;
}

/** Everything recorded as spent, failed attempts too, over verified targets. Any gap makes it unknown. */
export function costPerOutcome(campaign: Campaign): OutcomeCost {
  const unknown: OutcomeCost = { value: null, unit: null, source: null, status: "unavailable" };
  const counts = campaignCounts(campaign);
  const outcomes = counts.automated + counts.by_hand;
  const targets = fixedTargets(campaign);
  const costs = campaign.children.filter((child) => targets.includes(child.target)).map((child) => child.cost);
  const first = costs[0];
  if (!outcomes || !first?.unit || !first.source) return unknown;
  let total = 0;
  let estimated = false;
  for (const cost of costs) {
    if (typeof cost?.value !== "number" || cost.unit !== first.unit || cost.source !== first.source ||
        (cost.status !== "known" && cost.status !== "estimated")) return unknown;
    total += cost.value;
    estimated ||= cost.status === "estimated";
  }
  return {
    value: Math.round((total / outcomes) * 100) / 100,
    unit: first.unit,
    source: first.source,
    status: estimated ? "estimated" : "known",
  };
}

export function campaignRow(campaign: Campaign): CampaignRow {
  const { outside: _outside, ...counts } = campaignCounts(campaign);
  return {
    id: campaign.id,
    title: campaign.title,
    read_only: true,
    counts,
    halted: campaignHalted(campaign),
    cost_per_outcome: costPerOutcome(campaign),
  };
}

/** The campaign fields a board keeps; none on a row without them. */
export function campaignFields(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(["counts", "halted", "cost_per_outcome"]
    .filter((key) => row[key] !== undefined).map((key) => [key, row[key]]));
}

/** What a board line adds for a row that carries counts; empty for any other. */
export function campaignLine(row: Record<string, unknown>): string {
  const counts = row.counts as CampaignCounts | undefined;
  if (!counts) return "";
  const cost = row.cost_per_outcome as OutcomeCost | undefined;
  return ` · ${counts.total} targets: ${counts.automated} automated, ${counts.by_hand} by hand, ` +
    `${counts.unresolved} unresolved, ${counts.excluded} excluded` +
    `${row.halted === true ? " · halted" : ""}` +
    ` · cost per outcome ${typeof cost?.value === "number" ? `${cost.value} ${cost.unit}` : "unknown"}`;
}
