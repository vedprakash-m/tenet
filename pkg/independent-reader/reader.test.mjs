// The reader's own tests. Each states the specification sentence it rests on; none reads the fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { evaluate, evaluateSchemas } from './read.mjs';
import { canon } from './canon.mjs';
import { base32 } from './subject.mjs';
import { KNOWN, unexpected } from './known.mjs';

const sha = 'a'.repeat(40);
const entry = (path, oid = '1') => ({ mode: '100644', type: 'blob', oid: oid.repeat(40), path });

// ALG-01 step 2 and tech spec §8: the generated views `now.md` and `now.html` are not part of the subject.
test('the generated views are left out of the subject by default', () => {
  const run = (tree) => evaluate({ op: 'subject', trees: [tree] }).digests[0];
  assert.equal(run([entry('a.ts'), entry('now.md', '2'), entry('now.html', '3')]), run([entry('a.ts')]));
  assert.notEqual(run([entry('a.ts'), entry('docs/now.md', '2')]), run([entry('a.ts')]));
});

const take = (id, data) => ({ id, prev: ['E1'], type: 'lease.taken', work: 'CP-9000', time: '2026-01-01T01:00:00Z', by: 'b', data });
const created = (id = 'E1', station = 'build') => ({ id, prev: [], type: 'work.created', work: 'CP-9000', time: '2026-01-01T00:00:00Z', by: 'o', data: { title: 'T', station } });

// Tech spec §5: takes observed by then, expiring later, with no release by then; exact file or subtree; one overlap per take in ID order.
test('active leases and overlaps', () => {
  const events = [created(),
    take('L2', { paths: ['lib/a/'], expires_at: '2026-01-01T05:00:00Z' }),
    take('L3', { paths: ['lib/b.ts'], expires_at: '2026-01-01T02:00:00Z' }),
    take('L4', { expires_at: '2026-01-01T05:00:00Z' }),
    { id: 'R5', prev: ['L4'], type: 'lease.released', work: 'CP-9000', time: '2026-01-01T01:30:00Z', by: 'b', data: { take: 'L4' } },
  ];
  const r = evaluate({ op: 'activeLeasesAndOverlaps', as_of: '2026-01-01T02:00:00Z', candidate_paths: ['lib/a-x.ts', 'lib/a/z.ts', 'lib/b.ts'], events });
  assert.deepEqual(r.active_leases.map((l) => l.event_id), ['L2']);
  assert.deepEqual(r.overlaps, [{ event_id: 'L2', path: 'lib/a/z.ts', advisory: true }]);
  assert.equal(r.blocks_gate, false);
});

const delivery = (action, at, extra = {}) => ({ repository: 'o/r', pr: 7, action, delivery: `run-${at}-${action}`, attempt: 1, head_sha: sha, at, ...extra });
const forge = (input) => evaluate({ op: 'recordForgeEvent', ...input }).steps;
const stream = (station) => [created('E1', station)];

// Tech spec §6.2 and CP-0007: draft is Define, ready for review is Verify; only a legal edge of the pack moves work.
test('a lifecycle delivery moves only along a legal edge', () => {
  const [ready, draft] = forge({ initial_events: stream('build'), deliveries: [delivery('ready_for_review', '2026-01-01T01:00:00Z'), delivery('converted_to_draft', '2026-01-01T02:00:00Z')] });
  assert.equal(ready.recorded, true);
  assert.equal(ready.station, 'verify');
  assert.equal(draft.recorded, false);
  assert.equal(draft.reason, 'illegal-destination');
  assert.equal(draft.station, 'verify');
  assert.equal(draft.observation.data.forge.signed, false);
});

// CP-0007: a merged close records `integrated`, an unmerged close null; the observation carries signed: false and recorded_at.
test('close endpoints and the no-stream observation', () => {
  const [merged] = forge({ initial_events: stream('verify'), deliveries: [delivery('closed', '2026-01-01T01:00:00Z', { merged: true })] });
  const [dropped] = forge({ initial_events: stream('verify'), deliveries: [delivery('closed', '2026-01-01T01:00:00Z', { merged: false })] });
  assert.equal(merged.endpoint, 'integrated');
  assert.equal(dropped.endpoint, null);
  const [none] = forge({ initial_events: [], recorded_at: '2026-01-01T01:00:05Z', deliveries: [delivery('ready_for_review', '2026-01-01T01:00:00Z')] });
  assert.equal(none.reason, 'no-work-stream');
  assert.equal(none.observation.data.forge.recorded_at, '2026-01-01T01:00:05Z');
  assert.equal(none.observation.data.forge.signed, false);
});

// CP-0007: check redelivery, staleness, stream, then edge. CI §3: a rerun is the same record.
test('redelivery writes nothing and an older delivery is stale', () => {
  const d = delivery('ready_for_review', '2026-01-01T01:00:00Z');
  const [first, again] = forge({ initial_events: stream('build'), deliveries: [d, { ...d, attempt: 2 }] });
  assert.equal(again.redelivery, true);
  assert.deepEqual(again.forge, first.forge);
  const [old] = forge({ deliveries: [delivery('ready_for_review', '2026-01-01T01:00:00Z', { current_head_sha: sha, current_head_time: '2026-01-01T02:00:00Z' })] });
  assert.equal(old.reason, 'stale-forge-event');
});

// Kernel §1 and CP-0007: a contradicting delivery at the same time is a sibling; a later legal one names every head.
test('equal-time deliveries tie and a later one closes the tie', () => {
  const at = '2026-01-01T01:00:00Z';
  const r = forge({ initial_events: stream('build'), deliveries: [delivery('ready_for_review', at), delivery('converted_to_draft', at), delivery('converted_to_draft', '2026-01-01T02:00:00Z'), delivery('ready_for_review', '2026-01-01T03:00:00Z')] });
  assert.deepEqual(r[1].event.prev, r[0].event.prev);
  assert.equal(r[1].conflicts.length, 1);
  assert.equal(r[1].station, 'build');
  assert.equal(r[2].reason, 'illegal-destination');
  assert.equal(r[2].conflicts.length, 1);
  assert.equal(r[3].event.prev.length, 2);
  assert.deepEqual(r[3].conflicts, []);
  assert.equal(r[3].station, 'verify');
});

const legacy = (history, extra = {}) => ({ old: { id: 'CP-0049', title: 'Kernel schemas', type: 'ops', stage: 'x', status: 'x', history, ...extra } });

// CP-0049 behaviour: index zero creates, stations move, holding targets set status, and event ULIDs are derived.
test('legacy history becomes a chain of events', () => {
  const history = [{ at: '2026-11-23T09:00Z', to: 'intake', by: 'o' }, { at: '2026-11-23T09:00Z', to: 'define', by: 'o' }, { at: '2026-11-23T09:00Z', to: 'parked', by: 'o' }];
  const r = evaluateSchemas(legacy(history));
  assert.equal(r.work.work_type, 'ops'); // the selected pack's work_types; `minimal` when none is supplied
  assert.deepEqual(r.events.map((e) => e.type), ['work.created', 'work.moved', 'work.status']);
  const suffix = base32(createHash('sha256').update(canon({ work: 'CP-0049', index: 1, entry: history[1] })).digest().subarray(0, 10));
  assert.equal(r.events[1].id, `01M83T4CM0${suffix}`);
  assert.deepEqual(r.events[1].prev, [r.events[0].id]);
  assert.deepEqual(r.events[1].data, { station: 'define', 'x-legacy-entry': history[1] });
  assert.equal(r.events[2].data.status, 'parked');
  assert.equal(r.events[0].time, '2026-11-23T09:00:00Z');
});

// CP-0049 edge cases: holding first target, one TN-SCHEMA per invalid field in pointer order, invalid later rows skipped.
test('legacy import problems', () => {
  const held = evaluateSchemas(legacy([{ at: '2026-11-23T09:00Z', to: 'parked', by: 'o' }]));
  assert.equal(held.work, null);
  assert.deepEqual(held.events, []);
  assert.match(held.problems[0].message, /at \/history\/0\/to\.$/);
  const bad = evaluateSchemas(legacy([{ at: '2026-02-30T09:00Z', to: 'intake', by: 'o' }], { id: 'nope' }));
  assert.deepEqual(bad.problems.map((p) => p.message.split(' at ').at(-1)), ['/history/0/at.', '/id.']);
  assert.equal(bad.problems[0].line, null);
  const skipped = evaluateSchemas(legacy([{ at: '2026-11-23T09:00Z', to: 'intake', by: 'o' }, { at: 'x', to: 'define', by: 'o' }, { at: '2026-11-23T10:00Z', to: 'build', by: 'o' }]));
  assert.equal(skipped.events.length, 2);
});

// Agents §5: counters only rise. CP-0042: a shared decision account without T4 counts as detected, and says so.
test('a set step may not lower a counter; a shared account is named', () => {
  const loop = { loop: 'l', kind: 'fix', applies: { station: 'build', lanes: ['careful'] }, limits: { rounds: 2 }, steps: [{ id: 'dec', kind: 'set', set: { rounds: '-1' }, then: 'n' }, { id: 'n', kind: 'route', on: { advance: 'done', refuse: 'stop', 'human-gate': 'stop' } }] };
  assert.equal(evaluateSchemas({ schema: 'loop', document: loop }).pack_valid, false);
  loop.steps[0].set.rounds = '+1';
  assert.equal(evaluateSchemas({ schema: 'loop', document: loop }).pack_valid, undefined);
  const shared = evaluate({ op: 'observeTrustAndDecision', pr_opened_by_agent_session_for: 'a', decision_actor_account: 'a', host_t4_attested: false });
  assert.deepEqual(shared.reasons, ['shared-decision-account']);
});

// Kernel §1: open conflict heads are listed in conflicts and excluded from applied; a head is also held when it and
// another head of the same conflict carry forge data and have the same event time.
test('the heads of an open conflict are excluded from applied; only tied forge heads are held', () => {
  const move = (id, station, forge, time = '2026-01-01T01:00:00Z') => ({ id, prev: ['E1'], type: 'work.moved', work: 'CP-9000', time, by: 'b', data: { station, ...(forge ? { forge: {} } : {}) } });
  const run = (...moves) => evaluate({ op: 'reduce', as_of: '2026-01-02T00:00:00Z', events: [created(), ...moves] });
  const plain = run(move('M1', 'verify'), move('M2', 'define'));
  assert.deepEqual(plain.conflicts, [['M1', 'M2']]);
  assert.deepEqual(plain.applied, ['E1']);
  assert.deepEqual(plain.held, []);
  const tied = run(move('M1', 'verify', true), move('M2', 'define', true));
  assert.deepEqual(tied.applied, ['E1']);
  assert.deepEqual(tied.held, ['M1', 'M2']);
  assert.deepEqual(run(move('M1', 'verify', true), move('M2', 'define', true, '2026-01-01T02:00:00Z')).held, []);
  assert.deepEqual(run(move('M1', 'verify', true), move('M2', 'define', false)).held, []);
});

// CI §10: expired claim evidence makes the claim unsatisfied; the outcome is neutral at observe and protect, failure at verify and assure.
test('expired claim evidence concludes by level', () => {
  const run = (level, at) => evaluate({ op: 'requiredOutcome', level, evaluated_at: at, evidence_valid_until: '2026-01-01T00:00:00Z' });
  for (const [level, conclusion] of [['observe', 'neutral'], ['protect', 'neutral'], ['verify', 'failure'], ['assure', 'failure']]) {
    assert.deepEqual(run(level, '2026-01-01T00:00:00Z'), { claim_state: 'unsatisfied', conclusion });
  }
  assert.deepEqual(run('verify', '2025-12-31T23:59:59Z'), { claim_state: 'satisfied' });
});

const request = {
  request_id: 'sha256:r', work: 'pr-7', target: 'AB-1', decision_kind: 'approve', evaluation_id: 'ev1', policy_revision: 'p',
  choices: [{ id: 'approve', label: 'Approve' }], allowed_actors: ['o'], expires_at: '2026-01-02T00:00:00Z',
};
const snapshot = (level) => ({ level, tested_commit: sha, pr_author: 'bot', owners: [{ id: 'o', forge_accounts: ['o'] }] });
const record = (level, event) => evaluate({ op: 'recordAnswer', request, snapshot: snapshot(level), event: { source_id: 's', created_at: '2026-01-01T00:00:00Z', content_digest: 'd', ...event } });

// Kernel §3: a native review observation records reviewed_commit; when stale, also reviewed_revision with the same value.
test('a review observation names the reviewed commit', () => {
  const review = (commit) => record('protect', { kind: 'pull_request_review', state: 'approved', reviewer_login: 'o', reviewed_commit: commit }).observation;
  assert.equal(review(sha).reviewed_commit, sha);
  assert.equal(Object.hasOwn(review(sha), 'reviewed_revision'), false);
  const old = 'b'.repeat(40);
  assert.equal(review(old).reviewed_commit, old);
  assert.equal(review(old).reviewed_revision, old);
});

// CI §6: at assure an otherwise eligible approve, pick or bless without the suffix is kept as an observation, reports
// TN-DEC-AMBIGUOUS and prompts a fresh decision; not-useful takes no suffix and records feedback, not a decision.
test('an unsuffixed reply at assure is reported as ambiguous', () => {
  const reply = (body, extra = {}) => record('assure', { kind: 'issue_comment', author_login: 'o', body, ...extra });
  for (const body of ['/tenet approve', '/tenet pick approve']) {
    const r = reply(body);
    assert.equal(r.status, 'observation');
    assert.equal(r.code, 'TN-DEC-AMBIGUOUS');
    assert.deepEqual(r.findings.map((f) => [f.code, f.severity]), [['TN-DEC-AMBIGUOUS', 'warning']]);
    assert.equal(r.prompt_fresh_decision, true);
    assert.equal(r.decision, null);
    assert.equal(r.record_kind, 'decision-observation');
  }
  assert.equal(reply('/tenet approve @ev1').status, 'accepted');
  assert.equal(Object.hasOwn(reply('/tenet approve @ev1'), 'prompt_fresh_decision'), false);
  // Not otherwise eligible: the reason it is refused is reported, not ambiguity.
  assert.equal(reply('/tenet approve', { author_login: 'x' }).code, 'TN-DEC-ACTOR');
  assert.equal(reply('/tenet pick 9').code, null);
  const bless = (body) => evaluate({ op: 'recordAnswer', request: { ...request, target: 'd#s' }, snapshot: snapshot('assure'),
    section_context: { doc: 'd', section: 's', blessed_digest: 'x', commit_author: 'c' },
    event: { source_id: 's', created_at: '2026-01-01T00:00:00Z', content_digest: 'd', kind: 'issue_comment', author_login: 'o', body } });
  assert.equal(bless('/tenet bless d#s').code, 'TN-DEC-AMBIGUOUS');
  assert.equal(bless('/tenet bless d#s @ev1').status, 'accepted');
  const note = evaluate({ op: 'recordAnswer', request, snapshot: snapshot('assure'), findings: ['F1'], evaluation_id: 'ev1',
    event: { source_id: 's', created_at: '2026-01-01T00:00:00Z', content_digest: 'd', kind: 'issue_comment', author_login: 'o', body: '/tenet not-useful F1 noise' } });
  assert.equal(note.status, 'accepted');
  assert.equal(note.code, null);
  assert.equal(note.decision, null);
});

// Kernel §3: a late reply prompts a fresh decision.
test('a late reply prompts a fresh decision', () => {
  const r = record('protect', { kind: 'issue_comment', author_login: 'o', body: '/tenet approve', created_at: '2026-01-02T00:00:00Z' });
  assert.equal(r.code, 'TN-DEC-EXPIRED');
  assert.equal(r.prompt_fresh_decision, true);
});

// Kernel §3: TN-SCHEMA diagnostics for invalid legacy packet imports use legacy-packet as the diagnostic label.
test('import problems name the legacy-packet schema', () => {
  const [problem] = evaluateSchemas(legacy([{ at: '2026-11-23T09:00Z', to: 'parked', by: 'o' }])).problems;
  assert.match(problem.message, / failed legacy-packet schema validation at /);
  assert.match(problem.fix, / match the legacy-packet schema\.$/);
});

// Evidence §4: enforced* counts as enforced while the latest observation holds and is no more than 7 days old.
test('a trust observation of exactly 7 days still holds', () => {
  const observation = { t1: true, t2: true, t3: true, merge_requires_status: true, observed_at: '2026-01-01T00:00:00Z' };
  const level = (asOf) => evaluate({ op: 'observeTrust', observation, as_of: asOf }).guarantee;
  assert.equal(level('2026-01-08T00:00:00Z'), 'enforced*');
  assert.equal(level('2026-01-08T00:00:01Z'), 'detected');
});

// compare.mjs fails on any difference from the recorded expectations except the listed one.
test('only the listed difference passes the comparison', () => {
  const known = Object.entries(KNOWN);
  assert.equal(known.length, 1);
  const [[name, counters]] = known;
  assert.equal(counters.length, 2);
  assert.equal(unexpected(name, { wrong: [], missing: [...counters] }), false);
  assert.equal(unexpected(name, { wrong: [], missing: [] }), false);
  assert.equal(unexpected(name, { wrong: [], missing: [...counters, 'applied'] }), true);
  assert.equal(unexpected(name, { wrong: [{ at: 'x' }], missing: [] }), true);
  assert.equal(unexpected('other/case', { wrong: [], missing: [...counters] }), true);
  assert.equal(unexpected('other/case', { wrong: [], missing: [] }), false);
});
