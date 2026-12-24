// Dispatch one case to the reader. What the text does not define is reported, never guessed.
import { subjectDigest, dirtySubject, alias } from './subject.mjs';
import { reduce, replay } from './reduce.mjs';
import { validate } from './schema.mjs';
import { migrate } from './migrate.mjs';
import { requestIdentity, renderRequest, answer, answerBatch, revokedAt } from './decisions.mjs';

const unsupported = (why) => ({ supported: false, why });
const PRIMITIVES = ['subject', 'actor', 'claim', 'evidence', 'decision', 'event', 'work', 'criteria', 'step-assignment', 'step-result', 'loop'];
const checked = (schema, doc) => { const errors = validate(schema, doc); const limit = schema === 'loop' && errors.length === 0 ? { effective_steps_limit: doc.limits.steps ?? 20 } : {};
  return { schema, valid: errors.length === 0, errors, ...limit }; };

function schemas(j) {
  if (j.old) return migrate(j.old, { workTypes: j.workTypes ?? j.work_types });
  if (j.loop && j.steps) return checked('loop', j);
  if (j.schema && j.document) return checked(j.schema, j.document);
  if (j.schema === 'evidence' || j.evidence) return { results: [j.evidence ?? j.records].flat().map((d) => checked('evidence', d)) };
  if (j.schema === 'decision') return { results: j.records.map((d) => checked('decision', d)) };
  const out = [];
  for (const [key, doc] of Object.entries(j.records ?? j)) {
    const name = key.replace(/_/g, '-');
    if (PRIMITIVES.includes(name)) out.push(checked(name, doc));
  }
  return out.length ? { results: out } : unsupported('no schema named by the input');
}

export function evaluate(j) {
  if (j.scenarios) return { scenarios: j.scenarios.map((s) => ({ name: s.name, ...one({ pack: j.pack, ...s }) })) };
  return one(j);
}

function one(s) {
  const reduceWith = (events, context) => reduce({ events, asOf: s.as_of, pendingHours: s.pending_hours ?? 24, context });
  const answerWith = (request, event, extra = {}) => answer({ requests: [request].flat(), event, ...extra });
  switch (s.op) {
    case 'subject':
      if (s.dirty_working_tree) return dirtySubject();
      return { digests: s.trees.map((t) => subjectDigest(t, s.exclusions)) };
    case 'alias-and-subject': return { alias: alias(s.ulid, s.existing_aliases), digest: subjectDigest(s.tree) };
    case 'deriveAlias': return { checks: s.checks.map((c) => ({ name: c.name, alias: alias(s.ulid, c.existing_aliases) })) };
    case 'reduce':
      if (s.evaluations) return { evaluations: s.evaluations.map((at) => reduce({ events: s.events, asOf: at, pendingHours: s.pending_hours })) };
      return reduceWith(s.events, s.context);
    case 'readEvents': return { events: s.committed_files.map((f) => f.event).filter((e) => e.work === s.work) };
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
    case 'recordAnswerMultiPending': return answerWith(s.pending_requests, s.event, { snapshot: s.snapshot });
    case 'recordAnswerBatch': return answerBatch({ requests: [s.request], events: s.events, snapshot: s.snapshot });
    case 'recordAnswerAcrossRepositories':
      return { results: s.entries.map((e) => answerWith(e.request, e.event, { snapshot: s.snapshot })) };
    case 'persistAndAnswer': {
      const request = { request_id: requestIdentity(s.request_input), ...s.request_input };
      return { request_id: request.request_id, ...answerWith(request, s.event, { snapshot: s.snapshot }) };
    }
    case undefined: break;
    default: return unsupported(`the reading set does not define ${s.op}`);
  }
  if (s.stale_forge) return { incomplete_resolve: reduce({ events: s.incomplete_resolve_events, asOf: s.stale_forge.at, context: s.incomplete_resolve_context }) };
  if (s.signed_at && s.public_key) {
    const key = s.snapshot.owners.find((o) => o.id === s.actor)?.keys.find((k) => k.public_key === s.public_key);
    return key && revokedAt(key, s.signed_at) ? { status: 'rejected', code: 'TN-DEC-KEY-REVOKED' } : { status: key ? 'accepted' : 'rejected', code: null };
  }
  if (s.request && s.event) return answerWith(s.request, s.event, { snapshot: s.snapshot });
  if (s.events) return reduce({ events: s.events, asOf: s.as_of });
  return unsupported('no operation the reading set defines');
}

/** Kernel-schema inputs carry no `op`. */
export const evaluateSchemas = (j) => (j.scenarios
  ? { scenarios: j.scenarios.map((s) => ({ name: s.name, ...schemas(s) })) } : schemas(j));
