// Legacy packet import: kernel §3 "Work identity".
import { createHash } from 'node:crypto';
import { load } from './schema.mjs';
import { base32 } from './subject.mjs';
import { finding } from './canon.mjs';

const COPIED = ['lane', 'priority', 'due', 'levels', 'serves', 'implements', 'milestone', 'source', 'blocked_by', 'unblocks',
  'candidate', 'appetite', 'spent', 'owner_role', 'claimed_by'];
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function workUlid(id, created) {
  let t = Date.parse(created);
  let time = '';
  for (let i = 0; i < 10; i++) { time = CROCKFORD[t % 32] + time; t = Math.floor(t / 32); }
  return time + base32(createHash('sha256').update(`tenet:work:${id}`).digest().subarray(0, 10));
}

export function migrate(old, { workTypes = [], path = 'packet.yaml' } = {}) {
  const first = old?.history?.[0]?.at;
  if (!/^(pr-[1-9]\d*|CP-(\d{4}|[0-9A-HJKMNP-TV-Z]{6,52}))$/.test(old?.id ?? '') || !old.title || Number.isNaN(Date.parse(first))) {
    return { work: null, findings: [finding('TN-SCHEMA', 'error', `File ${path} failed work schema validation.`)] };
  }
  const created = new Date(Date.parse(first)).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const packet = load('packet');
  const released = packet.properties?.type?.enum ?? [];
  const work = {
    schema_version: 1, alias: old.id, ulid: workUlid(old.id, created), title: old.title,
    type: released.includes(old.type) ? old.type : null,
    work_type: workTypes.includes(old.type) ? old.type : null,
    created, 'x-legacy-packet': old,
  };
  const findings = [];
  const native = load('work').properties ?? {};
  const fits = (sub, v) => !sub?.enum || sub.enum.includes(v);
  for (const key of COPIED) {
    if (old[key] === undefined) continue;
    if (old[key] === null) { work[key] = null; continue; }
    const unsupported = !(key in native) || !fits(native[key], old[key]) || (key === 'candidate' && typeof old[key] === 'string');
    if (unsupported) findings.push(finding('TN-MIG-LEGACY', 'warning', `File ${path} kept the legacy value at /${key} only in the import snapshot.`));
    else work[key] = old[key];
  }
  return { work, findings };
}
