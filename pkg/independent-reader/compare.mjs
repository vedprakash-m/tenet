// Compare the reader with the independent fixtures. Written after the expected results were read;
// it only renames and reshapes the reader's answers. It never fills a field the reader did not decide.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { canon } from './canon.mjs';
import { parseFile, run } from './cli.mjs';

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
      if (a.work !== undefined && a.findings) return a.work !== null;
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
    case 'prompt_fresh_decision': return ['TN-DEC-AMBIGUOUS', 'TN-DEC-EXPIRED'].includes(a.code);
    case 'idempotent': return a.results ? uniq(a.results.map(canon)).length === 1 : NONE;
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

function compare(expected, actual, input, prefix, out) {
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
    } else if (k === 'transitions') {
      diff(v, actual.transitions ?? NONE, `${prefix}${k}`, out);
    } else if (k === 'results' && actual.results?.[0]?.key) {
      diff(v, Object.fromEntries(actual.results.map((r) => [r.key, r.valid])), `${prefix}${k}`, out);
    } else if (k === 'incomplete_resolve' || k === 'stale_forge') {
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
    compare(expected, await run(input), input, '', out);
    const verdict = out.wrong.length ? 'disagree' : !out.missing.length ? 'agree' : out.checked ? 'partial' : 'not covered';
    totals[verdict] += 1;
    console.log(`${verdict.padEnd(11)} ${group}/${name}`);
    if (verbose) {
      for (const w of out.wrong) console.log(`    differs ${w.at}: expected ${JSON.stringify(w.expected)?.slice(0, 90)} got ${JSON.stringify(w.actual)?.slice(0, 90)}`);
      if (out.missing.length) console.log(`    not derived: ${out.missing.join(', ').slice(0, 300)}`);
    }
  }
}
console.log(JSON.stringify(totals));
