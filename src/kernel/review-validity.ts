/** What a stored review delivery must keep, so that every reader can tell whether its approval still stands. */
type DecisionObservation = {
  forge_source_id: string; created_at: string; content_digest: string;
  observed_at?: string; state?: string; revoked?: true;
};

export function reviewSourceRevoked(
  observations: readonly DecisionObservation[],
  source: string,
): boolean {
  let latest: { time: number; revoked: boolean } | undefined;
  for (const observation of observations) {
    if (observation.forge_source_id !== source) continue;
    const time = Date.parse(observation.observed_at ?? observation.created_at);
    if (!Number.isFinite(time)) continue;
    const state = observation.state?.toLowerCase();
    const revoked = observation.revoked === true || state !== undefined &&
      (state !== "approved" || observation.observed_at !== undefined);
    if (!latest || time > latest.time || time === latest.time && revoked) latest = { time, revoked };
  }
  return latest?.revoked ?? false;
}

function reviewObservation(value: unknown): DecisionObservation | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.forge_source_id !== "string" || typeof record.created_at !== "string" ||
      typeof record.content_digest !== "string") return undefined;
  return { forge_source_id: record.forge_source_id, created_at: record.created_at, content_digest: record.content_digest,
    ...(typeof record.observed_at === "string" ? { observed_at: record.observed_at } : {}),
    ...(typeof record.state === "string" ? { state: record.state } : {}),
    ...(record.revoked === true ? { revoked: true } : {}) };
}

/** The same review source can have several immutable deliveries. A filed decision inherits that source's latest state. */
export function decisionRecordFilter(entries: Iterable<readonly [string, unknown]>, repository?: string) {
  const sources = new Map<string, DecisionObservation[]>();
  const keys = new Map<string, string>();
  const keyOf = (name: string) => /(?:^|\/)([a-f0-9]{64})(?:\.json)?$/.exec(name)?.[1];
  const dataOf = (value: unknown): Record<string, unknown> | undefined => {
    if (typeof value === "string") {
      try { value = JSON.parse(value); } catch { return undefined; }
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    if (record.kind !== "decision-observation") return record.source_kind === "pull_request_review" ? record : undefined;
    const data = record.data;
    return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : undefined;
  };
  const add = (name: string, value: unknown) => {
    const data = dataOf(value);
    if (data?.source_kind !== "pull_request_review" || repository && typeof data.repository === "string" &&
        data.repository.toLowerCase() !== repository.toLowerCase()) return undefined;
    const observation = reviewObservation(data.observation);
    if (!observation) return undefined;
    const repo = typeof data.repository === "string" ? data.repository.toLowerCase() : repository?.toLowerCase() ?? "";
    const source = `${repo}\0${observation.forge_source_id}`;
    const list = sources.get(source) ?? [];
    if (!list.some((item) => item.content_digest === observation.content_digest && item.created_at === observation.created_at &&
        item.observed_at === observation.observed_at && item.state === observation.state && item.revoked === observation.revoked)) list.push(observation);
    sources.set(source, list);
    const key = keyOf(name);
    if (key) keys.set(key, source);
    return source;
  };
  for (const [name, value] of entries) add(name, value);
  const sourceFor = (name: string, value?: unknown) => {
    const current = value === undefined ? undefined : add(name, value);
    const key = keyOf(name);
    return current ?? (key ? keys.get(key) : undefined);
  };
  const active = (name: string, value?: unknown): boolean => {
    const source = sourceFor(name, value);
    return !source || !reviewSourceRevoked(sources.get(source) ?? [], source.slice(source.indexOf("\0") + 1));
  };
  return Object.assign(active, {
    known: (name: string, value?: unknown): boolean => {
      const source = sourceFor(name, value);
      return !!source && (sources.get(source) ?? []).some((item) => !!item.state || item.revoked === true);
    },
  });
}
