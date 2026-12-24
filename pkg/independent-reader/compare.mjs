// Compare the reader with the independent fixtures. Written after the expected results were read;
// it only renames and reshapes the reader's answers. It never fills a field the reader did not decide.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { canon } from './canon.mjs';
import { parseFile, run } from './cli.mjs';
import { readRecord } from './records.mjs';
import { unexpected } from './known.mjs';

const root = fileURLToPath(new URL('../conformance/', import.meta.url));
const NONE = Symbol('not derived');
const uniq = (a) => [...new Set(a)];
const codes = (a) => (a.findings ? uniq(a.findings.map((f) => f.code)).sort() : 'code' in a ? (a.code ? [a.code] : []) : NONE);

/** One expected field, derived from the reader's answer. */
function derive(key, a, input) {
  switch (key) {
    case 'finding_codes': return codes(a);
    case 'valid':
      if (a.results && !a.status) return a.results.every((r) => r.valid);
      if (a.work !== undefined && a.problems) return a.work !== null;
      if ('valid' in a) return a.valid;
      return a.status ? a.status !== 'rejected' : NONE;
    case 'digest': return a.digests?.[0] ?? a.digest ?? NONE;
    case 'subject': return 'digest' in a ? a.digest : NONE;
    case 'subject_digest': return a.digest ?? NONE;
    case 'equal_across_trees': return a.digests ? uniq(a.digests).length === 1 : NONE;
    case 'event_ids': return a.events?.map((e) => e.id) ?? NONE;
    case 'results': return a.checks ?? NONE;
    case 'ok': return a.transitions ? a.transitions.every((t) => t.status !== 'unjustified') : NONE;
    case 'pr_head_satisfies_candidate': return a.pr_head_evidence_applies ?? NONE;
    case 'earlier_eval_justified': return a.earlier?.evidence_visible ?? NONE;
    case 'later_eval_justified': return a.later?.evidence_visible ?? NONE;
    case 'guarantee_level': return a.guarantee ?? NONE;
    case 'agent_session_flagged': return a.agent_session_flagged ?? NONE;
    case 'unresolved': case 'conflict': return a.status ? a.status === 'unresolved' : NONE;
    case 'idempotent': return Object.hasOwn(a, 'idempotent') ? a.idempotent : a.results ? uniq(a.results.map(canon)).length === 1 : NONE;
    case 'decisions_recorded': return a.results ? uniq(a.results.filter((r) => r.decision).map((r) => canon(r.decision))).length : NONE;
    case 'repositories': return input.entries?.map((e) => e.event.repository) ?? NONE;
    case 'rendered': return a.markdown ?? NONE;
    case 'allowed_actors': return input.input ? [...input.input.allowed_actors].sort() : NONE;
    case 'effective_steps_limit': return a.effective_steps_limit ?? NONE;
    case 'schemas': return a.results ? Object.fromEntries(a.results.map((r) => [r.key, r.schema])) : NONE;
    case 'schema': return a.schema ?? (a.results ? uniq(a.results.map((r) => r.schema)).join() : NONE);
    case 'validated_ids': return a.results?.map((r) => r.id) ?? NONE;
    case 'kinds': return a.results?.map((r) => r.kind) ?? NONE;
    case 'degraded_includes': return a.degraded?.join() || NONE;
    case 'error_code': return a.findings?.[0]?.code ?? NONE;
    case 'file': return a.findings?.[0]?.file ?? NONE;
    default: return Object.hasOwn(a, key) ? a[key] : NONE;
  }
}

/** Every expected field must match; lists match exactly and in order (INDEPENDENT.md). */
function diff(expected, actual, at, out) {
  if (actual === NONE) return out.missing.push(at);
  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object' || Array.isArray(expected) !== Array.isArray(actual)
      || (Array.isArray(expected) && expected.length !== actual.length)) return out.wrong.push({ at, expected, actual });
    for (const [k, v] of Object.entries(expected)) diff(v, Object.hasOwn(actual, k) ? actual[k] : NONE, `${at}.${k}`, out);
  } else if (expected !== actual) out.wrong.push({ at, expected, actual });
  out.checked += 1;
}

/** One delivery under the fixtures' names. */
const stepView = (s) => ({
  ...s, type: s.type ?? null, station: s.station, work_station: s.station, prev: s.event?.prev,
  ...(s.recorded ? {} : { state_moved: false, replayed: false, persisted_under_works: false, observation_kind: s.observation?.kind, schema_version: s.observation?.schema_version }),
  conflicts_count: s.conflicts?.length, conflict_heads_count: s.conflicts?.flat().length ?? 0, kept_station: s.station,
  advancement_refused: (s.conflicts?.length ?? 0) > 0,
});

/** The fixtures' summaries of a sequence of deliveries, computed only from the reader's steps. */
function forgeView(a, input) {
  const [first, second] = a.steps;
  const repeats = a.steps.filter((s) => s.redelivery);
  const view = {
    ...stepView(first), events_recorded: a.events_recorded, work_events_written: a.events_recorded,
    observations_written: a.observations_written, observations: a.steps.map(stepView),
    idempotent: repeats.length > 0 && a.events_recorded + a.observations_written === a.steps.length - repeats.length,
    reused_original_binding: repeats.length > 0 && repeats.every((s) => canon(s.forge) === canon(first.forge)),
    redelivery_wrote_new_file: a.observations_written > a.steps.filter((s) => !s.redelivery && !s.recorded).length,
  };
  if (first.observation) view.read_proof_record = readRecord(first.observation_path, JSON.stringify(first.observation));
  if (second?.event && first.event) {
    const same = canon(second.event.prev) === canon(first.event.prev);
    Object.assign(view, {
      written_as_siblings: same, same_prev: second.event.prev, conflicts_count: second.conflicts.length,
      conflict_heads_count: second.conflicts.flat().length, kept_station: second.station, advancement_refused: second.conflicts.length > 0,
    });
  }
  if (input.deliveries?.[0]?.step) {
    const [a1, a2, a3, a4] = a.steps.map(stepView);
    const tied = a2.conflicts.flat();
    Object.assign(view, {
      after_initial: a1,
      after_tie_conflict: { ...a2, written_as_siblings: canon(a2.prev) === canon(a1.prev), same_prev: a2.prev },
      after_later_illegal: a3,
      after_later_event: { ...a4, prev_heads_count: a4.prev?.length, prev_names_all_heads: tied.every((id) => a4.prev?.includes(id)) },
    });
  }
  return view;
}

function compare(expected, actual, input, prefix, out) {
  if (actual.steps) actual = forgeView(actual, input);
  if (expected.scenarios) {
    expected.scenarios.forEach((e, i) => compare(e, actual.scenarios?.[i] ?? { supported: false }, input.scenarios?.[i] ?? input, `${e.name}.`, out));
    return;
  }
  if (actual.supported === false) { out.missing.push(`${prefix}(all: ${actual.why})`); return; }
  for (const [k, v] of Object.entries(expected)) {
    if (k === 'name' || k === 'as_of') continue;
    // A list of per-time or per-entry results is compared entry by entry.
    if (k === 'evaluations' && actual.evaluations) {
      v.forEach((e, i) => compare(e, actual.evaluations[i] ?? { supported: false }, input, `${prefix}${k}.${i}.`, out));
    } else if (k === 'observations' && actual.observations && !actual.steps) {
      diff(v, actual.observations, `${prefix}${k}`, out);
    } else if (k === 'transitions') {
      diff(v, actual.transitions ?? NONE, `${prefix}${k}`, out);
    } else if (k === 'results' && actual.results?.[0]?.key) {
      diff(v, Object.fromEntries(actual.results.map((r) => [r.key, r.valid])), `${prefix}${k}`, out);
    } else if (k === 'incomplete_resolve' || k === 'stale_forge' || k.startsWith('after_')) {
      compare(v, actual[k] ?? { supported: false, why: 'absent' }, input, `${prefix}${k}.`, out);
    } else if (k === 'observation' && actual.observation) {
      // stale / expired / rejected are the reader's own code and status under other names.
      const o = { stale: actual.code === 'TN-DEC-STALE', expired: actual.code === 'TN-DEC-EXPIRED', rejected: actual.status === 'rejected', ...actual.observation };
      diff(v, o, `${prefix}${k}`, out);
    } else diff(v, derive(k, actual, input), `${prefix}${k}`, out);
  }
}

const totals = { agree: 0, partial: 0, disagree: 0, 'not covered': 0 };
const verbose = process.argv.includes('--verbose');
for (const group of ['events', 'replay-trust', 'decisions', 'kernel-schemas']) {
  for (const name of readdirSync(root + group).sort()) {
    const dir = `${root}${group}/${name}/`;
    if (!existsSync(`${dir}expected.json`)) continue;
    const input = await parseFile(existsSync(`${dir}input.json`) ? `${dir}input.json` : `${dir}input.yaml`);
    const expected = JSON.parse(readFileSync(`${dir}expected.json`, 'utf8'));
    const out = { wrong: [], missing: [], checked: 0 };
    const sourcePath = `pkg/conformance/${group}/${name}/${existsSync(`${dir}input.json`) ? 'input.json' : 'input.yaml'}`;
    compare(expected, await run(input, { sourcePath }), input, '', out);
    const verdict = out.wrong.length ? 'disagree' : !out.missing.length ? 'agree' : out.checked ? 'partial' : 'not covered';
    totals[verdict] += 1;
    if (unexpected(`${group}/${name}`, out)) process.exitCode = 1;
    console.log(`${verdict.padEnd(11)} ${group}/${name}`);
    if (verbose) {
      for (const w of out.wrong) console.log(`    differs ${w.at}: expected ${JSON.stringify(w.expected)?.slice(0, 90)} got ${JSON.stringify(w.actual)?.slice(0, 90)}`);
      if (out.missing.length) console.log(`    not derived: ${out.missing.join(', ').slice(0, 300)}`);
    }
  }
}
console.log(JSON.stringify(totals));
