// Forge lifecycle deliveries: tech spec §6.2, CI §§3-4, kernel §1 and the CP-0007 behaviour in plan/alpha.1.md.
import { canon, hex } from './canon.mjs';
import { reduce } from './reduce.mjs';
import { minimalPack } from './pack.mjs';

// Tech spec §6.2: draft is Define, ready for review is Verify.
const DESTINATION = { ready_for_review: 'verify', converted_to_draft: 'define' };

const forgeData = (d, recordedAt) => ({
  repository: d.repository, pr: d.pr, action: d.action, delivery: d.delivery, attempt: d.attempt, head_sha: d.head_sha,
  ...(d.resource_url ? { resource_url: d.resource_url } : {}), ...(recordedAt ? { recorded_at: recordedAt } : {}), signed: false,
});
/** CI §3: the source identity of a lifecycle event, the same across runs and attempts. */
const identity = ({ repository, pr, action, head_sha, at }) => canon({ repository, pr, action, head_sha, at });

/** An absent stream is one the input does not describe (station unknown); an empty one is no stream. */
export function recordForge({ deliveries, initial_events: initial, pack, work_station: station, recorded_at: recordedAt }) {
  const edges = (pack ?? minimalPack()).legal_edges;
  const streams = new Map();
  const records = new Map();
  const written = [];
  const files = new Map();
  let serial = 0;

  const streamOf = (pr) => {
    if (!streams.has(pr)) {
      const synthetic = { id: '0-stream', prev: [], type: 'work.created', work: `pr-${pr}`, time: '1970-01-01T00:00:00Z', data: station ? { station } : {} };
      streams.set(pr, [...(initial ?? [synthetic])]);
    }
    return streams.get(pr);
  };
  const view = (events) => {
    const r = reduce({ events, asOf: events.at(-1).time });
    return { station: r.state?.station ?? null, conflicts: r.conflicts };
  };

  const steps = deliveries.map((d) => {
    const key = identity(d);
    if (records.has(key)) return { ...records.get(key), redelivery: true };
    const base = { pr: d.pr, action: d.action, delivery: d.delivery, forge: forgeData(d, recordedAt) };
    const events = initial?.length === 0 ? [] : streamOf(d.pr);
    const keep = (result) => { records.set(key, result); return result; };
    const observe = (reason) => {
      const path = `observations/pr-${d.pr}/${hex(key)}.json`;
      const observation = { kind: 'forge-observation', schema_version: 1, data: { reason, forge: base.forge } };
      files.set(path, observation);
      return keep({ ...base, recorded: false, reason, ...(events.length ? view(events) : {}), observation_path: path, observation });
    };

    const at = Date.parse(d.at);
    // "An older event or head mismatch is stale."
    const older = (time) => time !== undefined && at < Date.parse(time);
    if ((d.current_head_sha && d.current_head_sha !== d.head_sha) || older(d.current_head_time)
      || events.some((e) => e.data?.forge && older(e.time))) return observe('stale-forge-event');
    if (!events.length) return observe('no-work-stream');

    const closing = d.action === 'closed';
    const type = closing ? 'work.closed' : 'work.moved';
    const to = DESTINATION[d.action];
    // A delivery that contradicts an event at the same time becomes its sibling, legal or not.
    const rival = events.find((e) => e.data?.forge && Date.parse(e.time) === at && (e.type !== type || e.data.station !== to));
    if (!closing && !rival) {
      const from = view(events).station;
      if (!to || (from && !edges.some(([a, b]) => a === from && b === to))) return observe('illegal-destination');
    }
    const named = new Set(events.flatMap((e) => e.prev));
    const prev = rival ? rival.prev : events.filter((e) => !named.has(e.id)).map((e) => e.id);
    serial += 1;
    const data = closing ? { endpoint: d.merged ? 'integrated' : null, forge: base.forge } : { station: to, forge: base.forge };
    const event = { id: `Z-forge-${String(serial).padStart(4, '0')}`, prev, type, work: events[0].work, time: d.at, data };
    events.push(event);
    written.push(event);
    return keep({ ...base, recorded: true, type, event, ...(closing ? { endpoint: data.endpoint } : {}), ...view(events) });
  });
  return { steps, events_recorded: written.length, observations_written: files.size };
}
