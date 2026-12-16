---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# CP-0063 Owner decision memo

> CP-0063 · Stop signal is an unsettled authority and replay contract · Lowest level that can decide is the Owner · **Needs Owner approval**

## What was attempted

Cross-checked the six open questions against the build contract, kernel replay, CI and readiness requirements. The current recorder can keep signed evaluations. The existing signer derives the evidence path from a canonical subject and receipt ID. Evidence retention and an index update on the records ref are separate operations. Neither operation makes an asynchronous evaluation atomic with a forge merge. [Open questions](open-questions.md) · [Build contract](../../../specs/plan/0.1.x.md#cp-0063--merge-time-atomicity-and-signed-recovery--r-143-r-175) · [Kernel §§1–2](../../../specs/tech-spec/kernel.md#1-state-reduction-and-replay) · [CI §§4–5 and 10](../../../specs/tech-spec/ci.md) · [R-143 and R-175](../../../specs/prd/catalog.md)

## Where it rubs

### OQ-63-1 · Merge authority

- **A · Protected synchronous admission.** Refresh the exact candidate, target revision, policy and floor, records tip, applicable controls and waiver clock. Grant `enforced*` only when the host can couple that refresh to the merge at its point of commitment. This requires a host capability and a stale-basis proof. A CLI wrapper that checks and then makes a separate merge request can still race.
- **B · Asynchronous detection.** Record `detected`, require a fresh human admission path, and withhold unattended merge. This works on hosts without a synchronous capability and can observe a stale transition only after the fact.
- **C · Hold all admission until a protected hook exists.** This avoids unsupported claims and makes advisory migration and forensic replay unavailable.

**Recommendation** · A with B as the explicit fallback. Prove a changed records-only floor and expiry crossing between check and commit, including a host that cannot compare the refreshed basis atomically.

### OQ-63-2 · Integration and recovery records

- **A · Treat evaluations as inventory.** Reuses the existing store. A candidate receipt does not prove that its commit integrated or that every first-parent integration was seen.
- **B · Keep a typed signed integration fact and a commit index.** Define schema v1 for `work.integrated` containing repository, default branch, integration commit and first parent, prior integration commit, sequence, authoritative integration time, work IDs, evaluation ID and waiver IDs. Use a domain-separated stable receipt ID and the CP-0046 envelope/path. Index it at `refs/tenet/records:health/integrations/<commit>.json`. Include receipt digest and path as index pointers. An index alone grants no replay authority. Missing or divergent writes between the two refs must be reconciled.
- **C · A separate signing store.** Simplifies inventory enumeration but creates a second trust and storage boundary that the build contract excludes.

**Recommendation** · B. Store the signed bytes first, then write the index by records-ref CAS. Replaying the same immutable tuple is idempotent. Quarantine competing tuples for one commit. A typed recovery receipt carries the selected reviewed anchor and predecessor digest under OQ-63-6. Approve the protected kernel addition separately as part of this answer. [Current signing code](../../../../src/core/sign.ts) · [Current evidence retention](../../../../src/verify/evidence.ts)

### OQ-63-3 · Missing, late or corrupt receipts

- **A · Bound late delivery.** Start an explicit 24-hour elapsed UTC grace period from the first **durably recorded trusted observation** of the integration. Keep the first date on redelivery. A gap is unknown from discovery and cannot authorize new quick or express work. At the deadline mark affected readiness declined until verified repair. The grace window acknowledges delivery latency and requires recording trusted observation time.
- **B · Decline immediately.** Simpler and safer to operate. Routine recorder delays would visibly decline otherwise healthy areas.
- **C · Infer a result from Git and show detected.** Useful as a diagnostic only. An unobserved waiver cannot be ruled out by Git history.

**Recommendation** · A. Treat corrupt signatures, conflicting bytes or an invalid predecessor as immediate provenance failures, and exact redelivery as a no-op. Allow a verified receipt after the deadline to repair by replay from the gap, with the period of unavailable authority retained in evidence. Preserve the active state when first observation time is unavailable. The 24 hours is a proposed integration delivery rule, independent of event replay's existing tentative-move timer.

### OQ-63-4 · Area readiness across simultaneous work

- **A · Fold all unresolved applicable exceptions and gaps per area.** Any active decline holds new express and quick admissions. Uncertain area coverage leaves every possibly affected area unknown. Complete replay or an explicit authorized recovery can clear only the affected facts. Multiple open exceptions require more state than a last-result view.
- **B · Use latest integration.** Easy to explain. A clean PR may hide an older unresolved area exception.
- **C · Allow a threshold.** Limits lane churn, but introduces new readiness policy beyond the current requirement.

**Recommendation** · A. Make arrival order irrelevant. Preserve in-flight lanes until their next gate and leave the other readiness criteria in R-143 in force.

### OQ-63-5 · Target-basis and expiry races

- **A · Refresh once and proceed.** Fast, with a remaining gap before commitment.
- **B · Return a typed re-evaluation result.** Report `basis_changed`, `waiver_expired` or `candidate_superseded` on the changed basis and discard the prior authority. An expiry equal to the refresh instant is expired. If a protected basis cannot be read or checked, classify it as a required-control failure where required. This costs an additional evaluation and makes the race visible.
- **C · Fail every race as a permanent refusal.** Sound but conflates ordinary candidate replacement with corruption.

**Recommendation** · B. Return `re-evaluate` for a known change and withhold admission until the new candidate passes. Keep missing authority distinguishable from a reported mismatch. Exercise both arrival orders with the injected merge clock.

### OQ-63-6 · Signed predecessor, orphan and CAS policy

- **A · Recover the unique anchored verified chain.** Hold an unanchored, malformed or corrupt chain with a provenance finding. Multiple eligible children preserve the active state and require explicit change-policy selection or a fresh reviewed floor. On CAS conflict, reread, revalidate the intended descendant and its authority at the new tip, then recompute. This requires authenticated evidence and may need an Owner resolution.
- **B · Pick a winner by time or ID.** Deterministic and inexpensive. The ordering would grant authority where there is a policy conflict.
- **C · Bootstrap from unsigned history.** Recovers availability at the cost of losing the signed chain guarantee.

**Recommendation** · A. Adopt the CP-0062 §6 Q3/Q7/Q8 semantics explicitly for shared recovery primitives. Already applied verified ancestors do not roll back the active state. A divergent receipt or an unrelated records tip never substitutes for the signed predecessor. Obtain approval of the shared interface before implementing that reader. [Proposed recovery rules](../../../specs/tech-spec/health-followon-reduction.md#6-automatic-baseline-tightening) · [Current snapshot verifier](../../../../src/verify/health-tighten.ts)

## Resolution

Keep enforcement, receipt-schema changes and recovery activation paused until the Owner decides. The Owner can reply with these lines, replacing any value with another option or named parameter.

```text
OQ-63-1 = A with B fallback
OQ-63-2 = B, schema v1 and existing evidence plus CAS index
OQ-63-3 = A, 24h from trusted first observation, late verified repair
OQ-63-4 = A
OQ-63-5 = B
OQ-63-6 = A, approve shared CP-0062 Q3/Q7/Q8 semantics
```

## Completeness checklist

- [x] Names the six unresolved decisions, risks, recommendations and supporting contract.
- [x] Names the authority boundary and requires the existing CP-0046 trust path.
- [x] Records holding the implementation as the first resolution step.
