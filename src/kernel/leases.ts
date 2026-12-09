import type { Event } from "../types/generated.js";

export type Lease = {
  event_id: string;
  by?: string;
  paths?: string[];
  expires_at: string;
  strength?: string;
};
export type LeaseOverlap = { event_id: string; path: string; advisory: true };

function before(event: Event, asOf: number): boolean {
  return event.time !== undefined && Date.parse(event.time) <= asOf;
}

export function activeLeases(events: readonly Event[], asOf: string): Lease[] {
  const time = Date.parse(asOf);
  const observed = events.filter((event) => before(event, time));
  const released = new Map<string, Set<unknown>>();
  for (const event of observed) {
    if (event.type !== "lease.released") continue;
    const ids = released.get(event.work) ?? new Set();
    ids.add(event.data?.lease_event);
    released.set(event.work, ids);
  }
  const leases = new Map<string, Lease>();
  for (const event of observed) {
    if (event.type !== "lease.taken" || released.get(event.work)?.has(event.id)) continue;
    const { paths, expires, expires_at: legacyExpiry, strength } = event.data ?? {};
    if (expires !== undefined && legacyExpiry !== undefined && expires !== legacyExpiry) continue;
    const expires_at = expires ?? legacyExpiry;
    if (typeof expires_at !== "string" || !(Date.parse(expires_at) > time)) continue;
    if (paths !== undefined && (!Array.isArray(paths) || !paths.every((item) => typeof item === "string"))) continue;
    leases.set(event.id, {
      event_id: event.id, expires_at,
      ...(event.by !== undefined ? { by: event.by } : {}),
      ...(paths !== undefined ? { paths } : {}),
      ...(typeof strength === "string" ? { strength } : {}),
    });
  }
  return [...leases.values()].sort((a, b) => a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0);
}

export function overlaps(leases: readonly Lease[], paths: readonly string[]): LeaseOverlap[] {
  const conflicts: LeaseOverlap[] = [];
  const normalize = (value: string) => value.replace(/\/+$/, "");
  const inside = (candidate: string, prefix: string) => candidate === prefix || candidate.startsWith(prefix + "/");
  for (const lease of [...leases].sort((a, b) => a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0)) {
    const matched = paths.find((item) => lease.paths === undefined || lease.paths.some((scope) =>
      inside(normalize(item), normalize(scope)) || inside(normalize(scope), normalize(item))));
    if (matched !== undefined) conflicts.push({ event_id: lease.event_id, path: matched, advisory: true });
  }
  return conflicts;
}
