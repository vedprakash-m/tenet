// Records-ref readers. Reading set: Part I plus the sections it names (ci.md §§3-4).
import { finding } from './canon.mjs';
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
