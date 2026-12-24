// Event reduction and replay: kernel §1 and ALG-05.
import { canon, ascii, finding } from './canon.mjs';

const HOUR = 3600000;
const stamp = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
const SCALAR = (v) => v === null || typeof v !== 'object';

function wellFormed(e) {
  return e && typeof e.id === 'string' && Array.isArray(e.prev) && typeof e.type === 'string' && typeof e.work === 'string';
}

/** The fields one event writes, as [field, value] pairs. */
function writes(e) {
  const d = e.data ?? {};
  switch (e.type) {
    case 'work.moved': return [['station', d.station]];
    case 'work.status': return [['status', d.status]];
    case 'work.changed': return Object.entries(d);
    case 'work.closed': return [['closed', d]];
    case 'claim.stated': return d.claim?.id ?? d.claim_id ?? d.id ? [[`claim:${d.claim?.id ?? d.claim_id ?? d.id}`, d.claim ?? d]] : [];
    default: return [];
  }
}

export function reduce({ events, asOf, pendingHours = 24, context = {} }) {
  const findings = [];
  const note = (code, id, message, severity = 'error') => findings.push({ id, f: finding(code, severity, message) });
  const held = new Set();

  // Same ID: identical content applies once; distinct content excludes every candidate.
  const byId = new Map();
  for (const e of events.filter(wellFormed)) {
    if (!byId.has(e.id)) byId.set(e.id, new Map());
    byId.get(e.id).set(canon(e), e);
  }
  const all = new Map();
  for (const [id, candidates] of byId) {
    if (candidates.size > 1) { held.add(id); note('TN-EV-DUP', id, `Duplicate event ID ${id} has conflicting content.`); }
    all.set(id, [...candidates.values()][0]);
  }
  const work = context.work ?? [...all.values()].filter((e) => e.type === 'work.created').sort((a, b) => ascii(a.id, b.id))[0]?.work
    ?? [...all.values()][0]?.work ?? null;
  const mine = [...all.values()].filter((e) => e.work === work).sort((a, b) => ascii(a.id, b.id));

  // Missing and cross-work predecessors.
  for (const e of mine) {
    for (const p of e.prev) {
      if (!all.has(p)) { held.add(e.id); note('TN-EV-ORPHAN', e.id, `Event ${e.id} references unknown predecessor ${p}.`, 'warning'); }
      else if (all.get(p).work !== work) { held.add(e.id); note('TN-EV-CROSS-WORK', e.id, `Event ${e.id} references predecessor ${p} from another work item.`); }
    }
  }
  // Cycles and self-links: an event that can reach itself.
  const reaches = (from, to) => {
    const seen = new Set();
    const stack = [...(all.get(from)?.prev ?? [])];
    while (stack.length) {
      const id = stack.pop();
      if (id === to) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...(all.get(id)?.prev ?? []));
    }
    return false;
  };
  for (const e of mine) {
    if (reaches(e.id, e.id)) { held.add(e.id); note('TN-EV-CYCLE', e.id, `Event ${e.id} participates in a cycle or self-link.`); }
  }
  // Dependents of anything held are held.
  for (let changed = true; changed;) {
    changed = false;
    for (const e of mine) if (!held.has(e.id) && e.prev.some((p) => held.has(p))) { held.add(e.id); changed = true; }
  }

  // Topological order, ties by ASCII id.
  const order = () => {
    const open = mine.filter((e) => !held.has(e.id));
    const done = new Set();
    const out = [];
    while (out.length < open.length) {
      const next = open.find((e) => !done.has(e.id) && e.prev.every((p) => done.has(p)));
      if (!next) break;
      done.add(next.id);
      out.push(next);
    }
    return out;
  };
  const ancestors = (e) => {
    const seen = new Set();
    const stack = [...e.prev];
    while (stack.length) {
      const id = stack.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...all.get(id).prev);
    }
    return seen;
  };

  const creationIds = mine.filter((e) => e.type === 'work.created' && !held.has(e.id));
  const roots = creationIds.filter((c) => !creationIds.some((o) => o !== c && ancestors(c).has(o.id)));
  if (roots.length !== 1) {
    note('TN-EV-NO-CREATE', work ?? '', `Work item ${work} has no valid unique creation event.`);
    return finish(null, null, [], [], []);
  }
  const creation = roots[0];

  /** Writers of each field among the given events that no other writer of that field descends from. */
  const headsOf = (writers) => writers.filter((w) => !writers.some((o) => o !== w && o.anc.has(w.id)));
  const conflictsIn = (fields) => {
    const out = [];
    const closers = headsOf(fields.get('closed') ?? []);
    for (const [field, writers] of fields) {
      let heads = headsOf(writers);
      // work.closed conflicts with any concurrent state event.
      if (field !== 'closed') {
        for (const c of closers) {
          for (const h of heads) if (!c.anc.has(h.id) && !h.anc.has(c.id)) out.push({ field, heads: [c.id, h.id], writers });
        }
      }
      if (heads.length > 1 && (field.startsWith('claim:') || field === 'closed' || new Set(heads.map((h) => canon(h.value ?? null))).size > 1)) {
        out.push({ field, heads: heads.map((h) => h.id), writers });
      }
    }
    return out;
  };

  const fields = new Map();
  const applied = [];
  const writer = (field, id, anc, value) => {
    if (!fields.has(field)) fields.set(field, []);
    fields.get(field).push({ id, anc, value });
  };
  for (const e of order()) {
    const anc = ancestors(e);
    if (e.type === 'decision.made' && e.data?.kind === 'resolve') {
      const eligible = (context.eligible_resolve_ids ?? []).includes(e.id);
      if (eligible) {
        const keep = e.data.keep ?? e.data.event ?? e.data.choice;
        const before = new Map([...fields].map(([k, ws]) => [k, ws.filter((w) => anc.has(w.id))]));
        const addressed = conflictsIn(before).filter((c) => c.heads.includes(keep));
        const missing = addressed.length === 0 || addressed.some((c) => c.heads.some((h) => !e.prev.includes(h)));
        if (missing) {
          held.add(e.id);
          note('TN-EV-RESOLVE', e.id, `Resolution ${e.id} omits one or more active conflict heads.`);
          continue;
        }
        for (const c of addressed) {
          const kept = c.writers.find((w) => w.id === keep);
          writer(c.field, e.id, anc, kept ? kept.value : (fields.get('closed') ?? []).find((w) => w.id === keep)?.value);
        }
      }
      applied.push(e.id);
      continue;
    }
    if (e.prev.some((p) => held.has(p))) { held.add(e.id); continue; }
    applied.push(e.id);
    if (e === creation) continue;
    if (e.type === 'work.moved' && e.data?.tentative) continue;
    for (const [field, value] of writes(e)) {
      // Non-scalar work.changed fields (tasks, dependencies) merge and never conflict (ALG-05 step 5).
      if (e.type === 'work.changed' && !SCALAR(value)) { writer(`merge:${field}:${e.id}`, e.id, anc, { field, value }); continue; }
      writer(field, e.id, anc, value);
    }
  }

  const conflicts = conflictsIn(fields).filter((c) => !c.field.startsWith('merge:'));
  const state = { work, ...(creation.data ?? {}) };
  for (const [field, writers] of fields) {
    const conflicted = conflicts.filter((c) => c.field === field);
    const blocked = new Set(conflicted.flatMap((c) => c.heads));
    let pool = writers;
    if (blocked.size) {
      // Keep the prior effective value: writers that precede every competing head.
      pool = writers.filter((w) => [...blocked].every((h) => h !== w.id && ancestors(all.get(h)).has(w.id)));
    }
    const last = headsOf(pool).at(-1);
    if (!last) continue;
    if (field.startsWith('merge:')) {
      const { field: name, value } = last.value;
      state[name] = Array.isArray(value) ? [...(state[name] ?? []), ...value] : value;
    } else if (field.startsWith('claim:')) {
      state.claims = { ...(state.claims ?? {}), [field.slice(6)]: last.value };
    } else if (field === 'closed') state.closed = true;
    else state[field] = last.value;
  }
  const grouped = new Map();
  for (const c of conflicts) grouped.set([...c.heads].sort().join(), [...new Set(c.heads)].sort(ascii));

  const tentative = applied.map((id) => all.get(id)).filter((e) => e.type === 'work.moved' && e.data?.tentative).map((e) => {
    const deadline = Date.parse(e.time) + pendingHours * HOUR;
    return { event_id: e.id, station: e.data.station, time: e.time, deadline: stamp(deadline), status: Date.parse(asOf) >= deadline ? 'unjustified' : 'tentative' };
  }).sort((a, b) => ascii(a.event_id, b.event_id));

  const moves = applied.map((id) => all.get(id)).filter((e) => e.type === 'work.moved' && !e.data?.tentative);
  const inConflict = new Set([...grouped.values()].flat());
  const justified = moves.filter((e) => !inConflict.has(e.id)).at(-1)?.data?.station ?? creation.data?.station ?? null;
  // Kernel §1: open conflict heads are excluded from applied; a head is also held when it and another head
  // of the same conflict carry forge data and have the same event time.
  for (const group of grouped.values()) {
    const forged = group.map((id) => all.get(id)).filter((e) => e.data?.forge);
    for (const e of forged) if (forged.some((o) => o !== e && Date.parse(o.time) === Date.parse(e.time))) held.add(e.id);
  }
  return finish(state, justified, tentative, [...grouped.values()], applied.filter((id) => !inConflict.has(id)));

  function finish(s, station, moves_, groups, done) {
    findings.sort((a, b) => ascii(a.f.code, b.f.code) || ascii(a.id, b.id));
    return {
      state: s, justified_station: station, tentative_moves: moves_,
      conflicts: groups.sort((a, b) => ascii(a.join(), b.join())),
      applied: done, held: [...held].sort(ascii), findings: findings.map((x) => x.f),
    };
  }
}

/** Replay transitions (kernel §1): a move is justified only by a recorded gate that precedes it. */
export function replay({ history, asOf, pendingHours = 24, snapshot = {} }) {
  const r = reduce({ events: history, asOf, pendingHours });
  const byId = new Map(history.map((e) => [e.id, e]));
  const transitions = [];
  let gate = null;
  let justified = null;
  for (const id of r.applied) {
    const e = byId.get(id);
    if (e.type === 'work.created') justified = e.data?.station ?? null;
    if (e.type === 'gate') gate = e;
    if (e.type !== 'work.moved' && e.type !== 'work.closed') continue;
    let status;
    let reason;
    if (e.data?.tentative) {
      status = Date.parse(asOf) >= Date.parse(e.time) + pendingHours * HOUR ? 'unjustified' : 'pending-evidence';
      reason = status === 'unjustified' ? 'pending deadline reached' : 'tentative move';
    } else if (gate && gate.data?.verdict === 'advance' && evidenceHolds(gate, snapshot.evidence_store)) {
      status = 'justified';
      justified = e.data?.station ?? justified;
    } else {
      status = 'unjustified';
      reason = gate ? 'recorded gate does not justify the move' : 'no recorded gate check';
    }
    gate = null;
    transitions.push({ event_id: id, type: e.type, status, ...(reason ? { reason } : {}) });
  }
  return { transitions, state: r.state && { ...r.state, endpoint: null }, justified_station: justified, tentative_moves: r.tentative_moves, findings: r.findings };
}

function evidenceHolds(gate, store = []) {
  const at = Date.parse(gate.data.evaluated_at ?? gate.time);
  return (gate.data.argument ?? []).every(({ evidence }) =>
    store.some((x) => x.id === evidence && x.result === 'pass' && (!x.valid_until || at < Date.parse(x.valid_until))));
}
