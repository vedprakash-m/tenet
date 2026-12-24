// Required outcomes, trust observations and close endpoints.
// Reading set: Part I plus the sections it names (ci.md §§3-10, ci/verified-outcomes.md, evidence.md §4).

const STALE_AFTER = 7 * 24 * 3600000;

/** evidence.md §4: enforced* counts only while the latest observation is under 7 days old and holds. */
export function observeTrust(o = {}, asOf) {
  const age = Date.parse(asOf) - Date.parse(o.observed_at);
  const stale = !(age < STALE_AFTER); // an unknown time cannot be shown to be fresh
  const trust = {
    t1: o.t1_protected_verifier ?? o.t1 ?? null, t2: o.t2_signed_identity ?? o.t2 ?? null,
    t3: o.t3_human_decision_proof ?? o.t3 ?? null, t4: o.t4_credential_separation ?? o.t4 ?? null,
    merge_requires_status: o.merge_requires_status ?? null,
  };
  const holds = trust.t1 === true && trust.t2 === true && trust.t3 === true && trust.merge_requires_status === true;
  return { ...trust, stale, guarantee: holds && !stale ? 'enforced*' : 'detected' };
}

/** ci.md §10, the rows that decide a conclusion from a named situation. */
export function requiredOutcome({ level, situation }) {
  const strict = level === 'verify' || level === 'assure';
  switch (situation) {
    case 'all-clear': return { conclusion: 'success' };
    case 'report-missing': return strict ? { conclusion: 'failure' } : { supported: false, why: 'ci.md §10 says "advisory" without naming a conclusion' };
    case 'ci-unavailable': return { conclusion: strict ? 'failure' : 'neutral', degraded: [] };
    case 'records-not-kept': return { conclusion: strict ? 'failure' : 'neutral', degraded: ['results not kept'] };
    default: return { supported: false, why: `ci.md §10 has no row for ${situation}` };
  }
}

/** ci.md §10, "Required claim evidence is missing or expired"; kernel §2: a value is expired at its deadline. */
export function claimEvidence({ level, evaluated_at: at, evidence_valid_until: until }) {
  if (!(Date.parse(at) >= Date.parse(until))) return { claim_state: 'satisfied' };
  const row = { claim_state: 'unsatisfied', cli_exit: 0, line: 'required claim evidence unavailable' };
  // "advisory" names no conclusion, so none is given below verify.
  return level === 'verify' || level === 'assure' ? { ...row, conclusion: 'failure' } : { ...row, advisory: true };
}

/** ci.md §10: "An override is a waiver recorded as accepted-without-verification." */
export const override = (waiver) => (waiver.kind === 'waive' && waiver.name === 'override'
  ? { accepted_without_verification: true, label: 'accepted-without-verification' }
  : { supported: false, why: 'not an override waiver' });

/** ci/verified-outcomes.md (marked "Proposed, needs Owner approval"): the endpoint of a merged change. */
export const endpoint = ({ merged, all_claims_satisfied }) => (merged
  ? { state: { endpoint: all_claims_satisfied ? 'integrated' : 'implemented-unverified' } }
  : { supported: false, why: 'only the endpoint of a merged change is defined' });

/** ci.md §6: a decision on a pull request the actor's own agent session opened is flagged; T4 unattested counts as detected. */
export const sharedAccount = ({ pr_opened_by_agent_session_for, decision_actor_account, host_t4_attested }) => ({
  flagged: pr_opened_by_agent_session_for === decision_actor_account,
  t4_attested: host_t4_attested === true,
  guarantee: host_t4_attested === true ? 'enforced*' : 'detected',
  // CP-0042 (plan/alpha.2.md) names the CI §10 situation `shared-decision-account`.
  reasons: pr_opened_by_agent_session_for === decision_actor_account && host_t4_attested !== true ? ['shared-decision-account'] : [],
});
