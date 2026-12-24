export type CampaignHaltChild = { target: string; verified: boolean; failed: boolean };

export function campaignHaltedState(
  targets: readonly string[], excluded: readonly { target: string }[],
  children: readonly CampaignHaltChild[], stop?: { failed: number },
): boolean {
  if (!stop) return false;
  if (!Number.isSafeInteger(stop.failed) || stop.failed < 1) return true;
  const omitted = new Set(excluded.map(({ target }) => target));
  return targets.filter((target) => {
    if (omitted.has(target)) return false;
    const matching = children.filter((child) => child.target === target);
    return matching.some((child) => child.failed) && !matching.some((child) => child.verified);
  }).length >= stop.failed;
}
