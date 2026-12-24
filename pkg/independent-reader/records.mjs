// Records-ref readers and forge observations. Reading set: Part I plus the sections it names (ci.md §§3-4).
import { canon, hex, finding } from './canon.mjs';
import { validate } from './schema.mjs';

const schemaFault = (path, schema, pointer) => ({
  findings: [{ ...finding('TN-SCHEMA', 'error', `File ${path} failed ${schema} schema validation at ${pointer}.`), file: path }],
});

/** kernel §2: preserve known values, leave absent facts unknown; an unreadable or unknown version is TN-SCHEMA. */
export function readRecord(path, content) {
  let value = null;
  const lines = /\.jsonl$/.test(path);
  try {
    value = lines ? content.split('\n').filter(Boolean).map((l) => JSON.parse(l)) : JSON.parse(content);
  } catch {
    if (!/\/latest$/.test(path)) return schemaFault(path, 'record', '/');
  }
  if (/(^|\/)rules\/\d{4}-\d{2}\.jsonl$/.test(path)) return { kind: 'rule-log', schema_version: null, unknown_fields: [] };
  if (/\/latest$/.test(path)) return { kind: 'latest', schema_version: null, unknown_fields: [] };
  if (value?.kind === 'forge-observation' && value.schema_version === 1) return { ...value, unknown_fields: [] };
  if (value?.schema_version !== 1) return schemaFault(path, 'proof-card', '/schema_version');
  const unknown = validate('proof-card', value).filter((e) => e.keyword === 'false').map((e) => e.pointer);
  return { kind: 'proof', schema_version: 1, evaluation_id: value.evaluation_id, unknown_fields: unknown.sort() };
}

/** ci.md §4: the observation ID is SHA-256 of RFC 8785 {repository, pr, action, head_sha, at}. */
export function observe(reason, delivery) {
  const { repository, pr, action, head_sha, at } = delivery;
  const id = hex(canon({ repository, pr, action, head_sha, at }));
  // The fields of data.forge are defined by CP-0007, outside the reading set; only the delivered facts are kept.
  const forge = { repository, pr, action, delivery: delivery.delivery, attempt: delivery.attempt, head_sha };
  return {
    recorded: false, reason, observation_path: `observations/pr-${pr}/${id}.json`, persisted_under_works: false,
    observation: { kind: 'forge-observation', schema_version: 1, data: { reason, forge } },
  };
}

/** ci.md §3: only the cases that need no action-to-station mapping are decided. */
export function forge(delivery, events) {
  if (events && events.length === 0) return observe('no-work-stream', delivery);
  if (delivery.current_head_sha && delivery.current_head_sha !== delivery.head_sha) return observe('stale-forge-event', delivery);
  return { supported: false, why: 'no text says which station each forge action moves to' };
}

/** A repeated source identity writes nothing new (ci.md §3 and §4). */
export function deliveries(list, events) {
  const results = list.map((d) => forge(d, events));
  if (results.some((r) => r.supported === false)) return results[0];
  const files = new Map(results.map((r) => [r.observation_path, r]));
  return {
    ...results[0], work_events_written: 0, observations_written: files.size,
    redelivery_wrote_new_file: files.size === list.length && list.length > 1,
    read_proof_record: readRecord(results[0].observation_path, JSON.stringify(results[0].observation)),
  };
}
