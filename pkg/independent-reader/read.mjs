// Dispatch one case to the reader. What the text does not define is reported, never guessed.
import { canon } from './canon.mjs';
import { subjectDigest, dirtySubject, alias } from './subject.mjs';
import { reduce, replay } from './reduce.mjs';
import { validate } from './schema.mjs';
import { migrate } from './migrate.mjs';
import { requestIdentity, renderRequest, answer, answerBatch, revokedAt, observed } from './decisions.mjs';
import { observeTrust, requiredOutcome, override, endpoint, sharedAccount } from './outcomes.mjs';
import { readRecord } from './records.mjs';
import { recordForge } from './forge.mjs';
import { activeLeases, overlaps } from './leases.mjs';

const unsupported = (why) => ({ supported: false, why });
const PRIMITIVES = ['subject', 'actor', 'claim', 'evidence', 'decision', 'event', 'work', 'criteria', 'step-assignment', 'step-result', 'loop'];
const checked = (schema, doc) => { const errors = validate(schema, doc); const limit = schema === 'loop' && errors.length === 0 ? { effective_steps_limit: doc.limits.steps ?? 20 } : {};
  const review = schema === 'evidence' && doc.payload?.invalid ? { status: doc.payload.status, invalid_ids: doc.payload.invalid.map((f) => f.id) } : {};
  // Agents §5: counters only rise. No other static check of `check --pack` is made here.
  const lowers = schema === 'loop' && errors.length === 0 && doc.steps.some((s) => s.kind === 'set' && Object.values(s.set ?? {}).some((v) => !/^\+[1-9]\d*$/.test(String(v))));
  return { schema, valid: errors.length === 0, errors, ...limit, ...(lowers ? { pack_valid: false } : {}), ...review, ...(doc.id ? { id: doc.id } : {}), ...(doc.kind ? { kind: doc.kind } : {}) }; };

function schemas(j, context = {}) {
  if (j.old) {
    const runs = Array.from({ length: j.repeat ?? 1 }, () => migrate(j.old, { workTypes: j.workTypes ?? j.work_types, ...context }));
    return { ...runs[0], ...(j.repeat ? { identical_across_repeats: new Set(runs.map(canon)).size === 1 } : {}) };
  }
  if (j.loop && j.steps) return checked('loop', j);
  if (j.schema && j.document) return checked(j.schema, j.document);
  if (j.schema === 'evidence' || j.evidence) return { results: [j.evidence ?? j.records].flat().map((d) => checked('evidence', d)) };
  if (j.schema === 'decision') return { results: j.records.map((d) => checked('decision', d)) };
  const out = [];
  for (const [key, doc] of Object.entries(j.records ?? j)) {
    const name = key.replace(/_/g, '-');
    if (PRIMITIVES.includes(name)) out.push({ key, ...checked(name, doc) });
  }
  return out.length ? { results: out } : unsupported('no schema named by the input');
}

export function evaluate(j) {
  if (j.scenarios) return { scenarios: j.scenarios.map((s) => ({ name: s.name, ...one({ pack: j.pack, op: j.op, level: j.level, ...s }) })) };
  return one(j);
}

function one(s) {
  const reduceWith = (events, context) => reduce({ events, asOf: s.as_of, pendingHours: s.pending_hours ?? 24, context });
  const answerWith = (request, event, extra = {}) => {
    const requests = [request].flat();
    const result = answer({ requests, event, ...extra });
    return observed({ result, event, work: extra.work ?? requests[0]?.work });
  };
  switch (s.op) {
    case 'subject':
      if (s.dirty_working_tree) return dirtySubject();
      return { digests: s.trees.map((t) => subjectDigest(t, s.exclusions)) };
    case 'alias-and-subject': {
      const first = alias(s.ulid, s.existing_aliases);
      return { alias: first, collided_alias: alias(s.ulid, [...s.existing_aliases, first]), digest: subjectDigest(s.tree) };
    }
    case 'readProofRecord':
      return s.records ? { records: s.records.map((r) => readRecord(r.path, r.content)) } : readRecord(s.path, s.content);
    case 'recordForgeEvent':
      return recordForge({ ...s, deliveries: s.deliveries ?? s.observations ?? [s.observation] });
    case 'activeLeasesAndOverlaps': {
      const leases = activeLeases(s.events, s.as_of);
      return { active_leases: leases, overlaps: overlaps(leases, s.candidate_paths), blocks_gate: false };
    }
    case 'observeTrust': return observeTrust(s.observation, s.as_of);
    case 'observeTrustAndDecision': return sharedAccount(s);
    case 'requiredOutcome': {
      if (s.waiver) return override(s.waiver);
      // Kernel §2: a value is expired at its deadline; ALG-07 calls a claim without fresh evidence unsatisfied.
      if (s.evidence_valid_until) return { claim_state: Date.parse(s.evaluated_at) >= Date.parse(s.evidence_valid_until) ? 'unsatisfied' : 'satisfied' };
      const trust = s.trust ? observeTrust(s.trust, s.as_of) : null;
      return { ...requiredOutcome(s), ...(trust ? { guarantee: trust.guarantee, stale: trust.stale } : {}) };
    }
    case 'gateHandoff':
      // Kernel §3: a request is persisted before an answer; without its pinned facts there is none to issue.
      return s.pinned_request && s.pinned_proof ? unsupported('request issue') : { request_issued: false, requests_written: 0 };
    case 'deriveAlias': return { checks: s.checks.map((c) => ({ name: c.name, alias: alias(s.ulid, c.existing_aliases) })) };
    case 'reduce':
      if (s.evaluations) return { evaluations: s.evaluations.map((at) => ({ ...reduce({ events: s.events, asOf: at, pendingHours: s.pending_hours }), active_leases: activeLeases(s.events, at) })) };
      return reduceWith(s.events, s.context);
    case 'readEvents':
      return { revision: s.revision, worktree_ignored: true, findings: [], events: s.committed_files.map((f) => f.event).filter((e) => e.work === s.work) };
    case 'replay':
      if (s.evaluations) return { evaluations: s.evaluations.map((at) => replay({ history: s.history, asOf: at, pendingHours: s.pending_hours, snapshot: s.snapshot })) };
      return replay({ history: s.history, asOf: s.as_of, pendingHours: s.pending_hours, snapshot: s.snapshot });
    case 'replayPair':
      // Kernel §1: a later observation supports a new evaluation and leaves the historical one as it was.
      return {
        earlier: { evidence_visible: Date.parse(s.evidence_recorded_at) <= Date.parse(s.earlier_eval_at) },
        later: { evidence_visible: Date.parse(s.evidence_recorded_at) <= Date.parse(s.later_eval_at) },
      };
    case 'replayCandidate':
      return {
        repository: s.repository, candidate_id: s.candidate_id, candidate_revision: s.candidate_revision,
        target_revision: s.target_revision, member_work: s.member_work, pr_head_evidence_applies: s.pr_head_revision === s.candidate_revision,
      };
    case 'makeAndRenderRequest': return { request_id: requestIdentity(s.input), markdown: renderRequest(s.input) };
    case 'recordAnswer':
      return answerWith(s.request ?? [], s.event, {
        snapshot: s.snapshot, section_context: s.section_context, findings: s.findings, work: s.work,
        evaluation_id: s.evaluation_id, persisted: s.persist_request_ok !== false,
      });
    case 'recordAnswerMultiPending': {
      const r = answerWith(s.pending_requests, s.event, { snapshot: s.snapshot });
      return { ...r, pending_remaining: s.pending_requests.length - (r.decision ? 1 : 0) };
    }
    case 'recordAnswerBatch': {
      const r = answerBatch({ requests: [s.request], events: s.events, snapshot: s.snapshot });
      const seen = new Map(s.events.map((e, i) => [e.source_id, observed({ result: r.results[i], event: e, work: s.request.work }).observation]));
      return { ...r, observations: [...seen.values()], observations_recorded: seen.size };
    }
    case 'recordAnswerAcrossRepositories':
      {
      const results = s.entries.map((e) => answerWith(e.request, e.event, { snapshot: s.snapshot }));
      const keys = s.entries.map((e) => canon([e.event.repository, e.event.source_id, e.request.request_id, e.request.evaluation_id, e.event.content_digest]));
      return { results, collapsed_as_redelivery: new Set(keys).size < keys.length };
    }
    case 'persistAndAnswer': {
      const request = { request_id: requestIdentity(s.request_input), ...s.request_input };
      // ci.md §4: where requests, presentations and decisions are kept, and what a presentation pins.
      return {
        request_id: request.request_id, ...answerWith(request, s.event, { snapshot: s.snapshot }),
        request_path_prefix: 'decisions/requests/', presentation_path_prefix: 'decisions/presentations/', decision_path_prefix: 'decisions/',
        presentation_pinned_fields: ['request_id', 'work', 'evaluation_id', 'commit', 'visible_source_id', 'presented_at'],
      };
    }
    case undefined: break;
    default: return unsupported(`the reading set does not define ${s.op}`);
  }
  if (s.merged !== undefined) return endpoint(s);
  if (s.stale_forge) return { stale_forge: recordForge({ deliveries: [s.stale_forge] }).steps[0], incomplete_resolve: reduce({ events: s.incomplete_resolve_events, asOf: s.stale_forge.at, context: s.incomplete_resolve_context }) };
  if (s.signed_at && s.public_key) {
    const key = s.snapshot.owners.find((o) => o.id === s.actor)?.keys.find((k) => k.public_key === s.public_key);
    return key && revokedAt(key, s.signed_at) ? { status: 'rejected', code: 'TN-DEC-KEY-REVOKED' } : { status: key ? 'accepted' : 'rejected', code: null };
  }
  if (s.request && s.event) return answerWith(s.request, s.event, { snapshot: s.snapshot });
  if (s.events) return reduce({ events: s.events, asOf: s.as_of });
  return unsupported('no operation the reading set defines');
}

/** Kernel-schema inputs carry no `op`. */
export const evaluateSchemas = (j, context) => (j.scenarios
  ? { scenarios: j.scenarios.map((s) => ({ name: s.name, ...schemas(s, context) })) } : schemas(j, context));
