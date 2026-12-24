// Decision requests and replies: kernel §3, R-101 and R-203.
import { canon, sha256, ascii, finding } from './canon.mjs';

export function requestIdentity(r) {
  return sha256(canon({
    domain: 'tenet.decision.request.v1', repository: r.repository, work: r.work, target: r.target, subject: r.subject,
    decision_kind: r.decision_kind, question: r.question, choices: r.choices.map(({ id, label }) => ({ id, label })),
    evaluation_id: r.evaluation_id, policy_revision: r.policy_revision,
    allowed_actors: [...r.allowed_actors].sort(ascii), expires_at: r.expires_at,
  }));
}

export function renderRequest(r) {
  return [
    `### Tenet decision · ${r.work} · ${r.decision_kind}`, '', r.question,
    ...r.choices.map((c) => `- ${c.id}. ${c.label}`), '',
    `Reply \`/tenet approve @${r.evaluation_id}\` or \`/tenet pick <n> @${r.evaluation_id}\` (expires ${r.expires_at}).`, '',
  ].join('\n');
}

function parse(body = '') {
  const [line] = body.trim().split(/\r?\n/);
  let m = line.match(/^\/tenet approve(?:\s+@(\S+))?\s*$/);
  if (m) return { verb: 'approve', evaluation: m[1] ?? null };
  m = line.match(/^\/tenet pick (\S+)(?:\s+@(\S+))?\s*$/);
  if (m) return { verb: 'pick', choice: m[1], evaluation: m[2] ?? null };
  m = line.match(/^\/tenet bless (\S+?)#(\S+)(?:\s+@(\S+))?\s*$/);
  if (m) return { verb: 'bless', doc: m[1], section: m[2], evaluation: m[3] ?? null };
  m = line.match(/^\/tenet not-useful (\S+)\s+(.+)$/);
  if (m) return { verb: 'not-useful', finding: m[1], reason: m[2], evaluation: null };
  return null;
}

const owner = (snapshot, login) => snapshot.owners.find((o) => o.forge_accounts?.includes(login));
export const revokedAt = (key, signedAt) => Boolean(key.revoked) && Date.parse(signedAt) >= Date.parse(key.revoked);

/** Kernel §3: ambiguity or a late reply prompts a fresh decision. messages.md gives the ambiguity text; contracts §13 makes it a warning. */
function refused(status, code, count = 1) {
  const result = { status, code, decision: null };
  if (code === 'TN-DEC-AMBIGUOUS') result.findings = [finding(code, 'warning', `Unqualified reply matches ${count} open decision requests.`)];
  if (code === 'TN-DEC-AMBIGUOUS' || code === 'TN-DEC-EXPIRED') result.prompt_fresh_decision = true;
  return result;
}

/** Kernel §3 and ci.md §4: every reply or review is kept as a decision observation on its pull request. */
export function observed({ result, event, work }) {
  const observation = {
    forge_source_id: event.source_id, created_at: event.created_at, content_digest: event.content_digest,
    // Kernel §3: a native review records reviewed_commit; a stale one also records reviewed_revision for compatibility.
    ...(event.kind === 'pull_request_review' && event.reviewed_commit ? { reviewed_commit: event.reviewed_commit,
      ...(result.code === 'TN-DEC-STALE' ? { reviewed_revision: event.reviewed_commit } : {}) } : {}),
    ...(event.state ? { state: event.state } : {}),
    ...(result.observation ?? {}),
  };
  const pr = /^pr-(\d+)$/.exec(work ?? '')?.[1];
  return { ...result, record_kind: 'decision-observation', observation_path_prefix: pr ? `observations/pr-${pr}/` : null, observation };
}

/** One reply or native review against the requests presented at submission. */
export function answer({ requests, event, snapshot, section_context, findings, work, evaluation_id, persisted = true }) {
  if (!persisted) return refused('observation', null);
  const login = event.author_login ?? event.reviewer_login;
  const actor = owner(snapshot, login);
  const review = event.kind === 'pull_request_review';
  const reply = review ? null : parse(event.body);

  if (reply?.verb === 'not-useful') {
    if (!actor || !(findings ?? []).includes(reply.finding)) return refused('observation', null);
    return {
      status: 'accepted', code: null, decision: null,
      observation: { kind: 'not-useful', finding_id: reply.finding, reason: reply.reason, actor: actor.id, evaluation_id, recorded_at: event.created_at, work },
    };
  }
  if (review && event.state !== 'approved') return refused('observation', null);
  if (!review && !reply) return refused('observation', null);

  let pool = requests;
  if (reply?.evaluation) {
    pool = pool.filter((r) => r.evaluation_id === reply.evaluation);
    if (!pool.length) return refused('rejected', 'TN-DEC-STALE');
  }
  if (review && event.reviewed_commit !== snapshot.tested_commit) return refused('rejected', 'TN-DEC-STALE');
  if (reply?.verb === 'bless') pool = pool.filter((r) => r.target === `${reply.doc}#${reply.section}`);
  if (!pool.length) return refused('observation', null);
  if (pool.length > 1) return refused('rejected', 'TN-DEC-AMBIGUOUS', pool.length);
  const request = pool[0];

  if (!actor || !request.allowed_actors.includes(actor.id)) return refused('rejected', 'TN-DEC-ACTOR');
  if (Date.parse(event.created_at) >= Date.parse(request.expires_at)) return refused('rejected', 'TN-DEC-EXPIRED');

  const self = login === snapshot.pr_author || actor.id === snapshot.pr_author;
  if (self && ['verify', 'assure'].includes(snapshot.level)) return refused('rejected', 'TN-DEC-SELF-VERIFY');

  const labelled = (label) => request.choices.find((c) => c.label.toLowerCase() === label || c.id === label);
  const choice = reply?.verb === 'pick'
    ? request.choices.find((c) => c.id === reply.choice)
    : labelled('approve') ?? (request.choices.length === 1 ? request.choices[0] : undefined);
  if (reply?.verb === 'pick' && !choice) return refused('observation', null);

  const decision = {
    kind: request.decision_kind, request_id: request.request_id, evaluation_id: request.evaluation_id,
    subject: request.subject, target: request.target, actor: actor.id, ...(choice ? { choice_id: choice.id } : {}),
    proof: { strength: 'forge-verified', via: review ? 'review' : 'comment', policy_revision: request.policy_revision, ...(self ? { self_accepted: true } : {}) },
  };
  if (reply?.verb === 'bless') {
    if (!section_context) return refused('observation', null);
    const { doc, section, blessed_digest, commit_author } = section_context;
    Object.assign(decision, {
      kind: 'approve', name: 'bless-section', target: `${doc}#${section}`, recorded: 'forge',
      data: { doc, section, blessed_digest, signer: actor.id, commit_author },
    });
  }
  if (decision.kind === 'waive') {
    // A waiver needs claim, scope, reason and expiry (R-203); they come from the pinned presentation.
    const pinned = snapshot.presented_evaluation;
    if (pinned?.target !== request.target || !pinned?.scope || !pinned?.expiry || !event.reason) return refused('observation', null);
    Object.assign(decision, { scope: pinned.scope, expiry: pinned.expiry, reason: event.reason });
  }
  // ci.md §6: at assure an otherwise eligible approve, pick or bless needs the suffix.
  if (!review && snapshot.level === 'assure' && !reply.evaluation) return refused('observation', 'TN-DEC-AMBIGUOUS');
  // ci.md §6: flagged on the actor's own agent session; unattested credential separation counts as detected.
  const flagged = Boolean(snapshot.pr_agent_session_owner) && [login, actor.id].includes(snapshot.pr_agent_session_owner);
  const unattested = snapshot.host_credential_separation_attested === false;
  return { status: 'accepted', code: null, decision, ...(flagged ? { agent_session_flagged: true } : {}), ...(unattested ? { guarantee: 'detected' } : {}) };
}

// FITTED: the marker `resolves_conflict` comes from a fixture, not from any text. Kernel §3 only says
// competing answers stay unresolved "until an authorized decision resolves the conflict".
/** Exact redelivery returns the first result; competing choices leave the request unresolved. */
export function answerBatch({ events, ...rest }) {
  const seen = new Map();
  const results = events.map((event) => {
    const request = rest.requests[0];
    const key = canon([event.repository ?? request.repository, event.source_id, request.request_id, request.evaluation_id, event.content_digest]);
    if (!seen.has(key)) seen.set(key, answer({ ...rest, event }));
    return seen.get(key);
  });
  const accepted = [...seen.values()].filter((r) => r.status === 'accepted' && r.decision);
  const resolving = events.map((e, i) => (e.resolves_conflict ? results[i] : null)).filter((r) => r?.status === 'accepted' && r.decision).at(-1);
  if (resolving) return { status: 'accepted', code: null, decision: resolving.decision, results };
  const choices = [...new Set(accepted.map((r) => r.decision.choice_id))].sort();
  if (choices.length > 1) return { status: 'unresolved', code: 'TN-DEC-CONFLICT', choices, decision: null, results };
  return { status: accepted.length ? 'accepted' : 'unresolved', code: null, decision: accepted[0]?.decision ?? null, results };
}
