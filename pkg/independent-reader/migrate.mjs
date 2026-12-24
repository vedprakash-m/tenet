// Legacy packet import: kernel §3 "Work identity" and the CP-0049 behaviour in plan/alpha.1.md.
import { createHash } from 'node:crypto';
import { load } from './schema.mjs';
import { base32 } from './subject.mjs';
import { canon, ascii, finding } from './canon.mjs';
import { minimalPack } from './pack.mjs';

const COPIED = ['lane', 'priority', 'due', 'levels', 'serves', 'implements', 'milestone', 'source', 'blocked_by', 'unblocks',
  'candidate', 'appetite', 'spent', 'owner_role', 'claimed_by'];
const HOLDING = ['blocked', 'waiting-owner', 'parked', 'active', 'cancelled', 'superseded'];
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const AT = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d)(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/;

/** UTC whole seconds, or null for anything that is not a real calendar time. */
function seconds(at) {
  const m = typeof at === 'string' && AT.exec(at);
  if (!m) return null;
  const [y, mo, d, h, mi, s = 0] = m.slice(1).map((v) => (v === undefined ? undefined : Number(v)));
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d || h > 23 || mi > 59 || s > 59) return null;
  return new Date(Date.parse(at)).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function ulid(at, seed) {
  let t = Date.parse(at);
  let time = '';
  for (let i = 0; i < 10; i++) { time = CROCKFORD[t % 32] + time; t = Math.floor(t / 32); }
  return time + base32(createHash('sha256').update(seed).digest().subarray(0, 10));
}
export const workUlid = (id, created) => ulid(created, `tenet:work:${id}`);

export function migrate(old, { workTypes = minimalPack().work_types, sourcePath = 'packet.yaml' } = {}) {
  const invalid = new Set();
  const history = Array.isArray(old?.history) ? old.history : [];
  if (!/^(pr-[1-9]\d*|CP-(\d{4}|[0-9A-HJKMNP-TV-Z]{6,52}))$/.test(old?.id ?? '')) invalid.add('/id');
  if (typeof old?.title !== 'string' || !old.title) invalid.add('/title');
  if (!history.length) invalid.add('/history');
  const rows = history.map((entry) => {
    const at = seconds(entry?.at);
    const bad = [!at && 'at', !(typeof entry?.to === 'string' && entry.to) && 'to', !(typeof entry?.by === 'string' && entry.by) && 'by'].filter(Boolean);
    return { entry, at, bad };
  });
  if (rows[0] && HOLDING.includes(rows[0].entry?.to)) rows[0].bad.push('to');
  rows.forEach((r, i) => { for (const f of r.bad) invalid.add(`/history/${i}/${f}`); });

  // The text names no schema for a legacy record; the released one is `packet.json`.
  const schemaProblem = (pointer) => ({
    ...finding('TN-SCHEMA', 'error', `File ${sourcePath} failed packet schema validation at ${pointer}.`),
    file: sourcePath, fix: `Update ${sourcePath} at ${pointer} to match the packet schema.`,
  });
  const problems = [...invalid].map((pointer) => ({ pointer, finding: schemaProblem(pointer) }));
  const done = (work, events) => ({
    work, events,
    problems: problems.sort((a, b) => ascii(a.pointer, b.pointer)).map((p) => p.finding),
  });
  if (invalid.has('/id') || invalid.has('/title') || !rows.length || rows[0].bad.length) return done(null, []);

  const created = rows[0].at;
  const released = load('packet').properties?.type?.enum ?? [];
  const work = {
    schema_version: 1, alias: old.id, ulid: workUlid(old.id, created), title: old.title,
    type: released.includes(old.type) ? old.type : null,
    work_type: workTypes.includes(old.type) ? old.type : null,
    created, 'x-legacy-packet': old,
  };
  const native = load('work').properties ?? {};
  const fits = (sub, v) => !sub?.enum || sub.enum.includes(v);
  for (const key of COPIED) {
    if (old[key] === undefined) continue;
    if (old[key] === null) { work[key] = null; continue; }
    const unsupported = !(key in native) || !fits(native[key], old[key]) || (key === 'candidate' && typeof old[key] === 'string');
    if (!unsupported) { work[key] = old[key]; continue; }
    problems.push({ pointer: `/${key}`, finding: {
      ...finding('TN-MIG-LEGACY', 'warning', `File ${sourcePath} kept the legacy value at /${key} only in the import snapshot.`),
      file: sourcePath, fix: `Use a supported value at /${key} in ${sourcePath} if it should appear in imported work or events.`,
    } });
  }

  const events = [];
  rows.forEach(({ entry, at, bad }, index) => {
    if (bad.length) return; // an invalid later row is skipped and keeps its index
    const identity = Object.fromEntries(['alias', 'ulid', 'title', 'type', 'work_type', 'created', 'parent_campaign']
      .filter((k) => work[k] !== undefined && work[k] !== null).map((k) => [k, work[k]]));
    let type = 'work.moved';
    let data = { station: entry.to };
    if (index === 0) { type = 'work.created'; data = { ...identity, station: entry.to }; }
    else if (HOLDING.includes(entry.to)) { type = 'work.status'; data = { status: entry.to }; }
    events.push({
      id: ulid(at, canon({ work: old.id, index, entry })), prev: events.length ? [events.at(-1).id] : [],
      type, work: old.id, time: at, by: entry.by, data: { ...data, 'x-legacy-entry': entry },
    });
  });
  return done(work, events);
}
