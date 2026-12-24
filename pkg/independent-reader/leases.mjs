// Advisory leases: tech spec §5 and CP-0007's exports `activeLeases` and `overlaps`.
import { ascii } from './canon.mjs';

/** Takes observed by `asOf` that expire later and have no release by then. */
export function activeLeases(events, asOf) {
  const now = Date.parse(asOf);
  const seen = events.filter((e) => Date.parse(e.time) <= now);
  // The text says a release names its take, without naming the data key.
  const released = (take) => seen.some((r) => r.type === 'lease.released' && r.work === take.work && Object.values(r.data ?? {}).includes(take.id));
  return seen
    .filter((e) => e.type === 'lease.taken' && Date.parse(e.data?.expires_at) > now && !released(e))
    .sort((a, b) => ascii(a.id, b.id))
    .map((e) => ({ event_id: e.id, by: e.by, ...(e.data.paths ? { paths: e.data.paths } : {}), expires_at: e.data.expires_at }));
}

/** Exact file or slash-delimited subtree; an omitted scope covers everything; one advisory overlap per take. */
export function overlaps(leases, paths) {
  const covers = (scope, path) => !scope || scope.map((s) => s.replace(/\/$/, '')).some((s) => path === s || path.startsWith(`${s}/`));
  return leases.flatMap((l) => {
    const path = paths.find((p) => covers(l.paths, p));
    return path === undefined ? [] : [{ event_id: l.event_id, path, advisory: true }];
  });
}
