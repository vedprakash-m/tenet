---
tenet: {spec: 1, doc: tech-spec, level: L2, version: "0.1", owner: ved}
sections:
  _preamble: {state: draft, digest: null, flags: []}
  5-matrix-and-multi-run-reduction: {state: draft, digest: null, flags: []}
  6-automatic-baseline-tightening: {state: draft, digest: null, flags: []}
---
# Tenet technical specification: matrix reduction and baseline tightening

> Level L2 · Version 0.1 · Part of [health.md](health.md) · **Needs Owner approval** · Budget: 6,000 tokens

**Context card.** Proposed rules for matrix report admission and baseline tightening. Section numbers continue from [health.md](health.md). Existing single-report behavior stays governed by health §§1–3.

## 5. Matrix and multi-run reduction

> **Needs Owner approval for CP-0061.**

1. **Q1 (proposed).** For matrix checks this extends [health §1](health.md#1-health-schemas-and-inputs). Require `mode: "matrix-agree" | "matrix-distinct"` and nonempty `shards`. Each shard needs unique ASCII `id` and pinned `job`. Omit `index` only for one execution. Require `scope_globs` for distinct and default to indicator scope for agree. `required` defaults true. Missing optional shards must leave full expected coverage. Bind reports by `(check, shard_id, slot)`. The primary slot is `report`. Pin secondary `checks.<name>.health_reports[]` entries as `{id, format, indicators}`. Each indicator consumes one pinned slot.

2. **Q2 (proposed).** A reducer diagnostic is `{code, detail: {check, reason, shard_ids, slot}}` with unique sorted IDs. Use its routed code on the admission finding. Where the registry template accepts `detail`, interpolate its RFC 8785 bytes. Route `missing-shard` to `TN-REPORT-MISSING`, `unknown-shard`, `overlapping-selector` and `conflicting-payload` to `TN-HEALTH-INCOMPATIBLE`, and `swapped-scope` to `TN-HEALTH-PROVENANCE`. Use `TN-REPORT-MALFORMED` for malformed reports and `TN-POLICY-SCHEMA` for an invalid or absent manifest. Admission refusals have no normalized value. Applicable enforcement separately blocks with `TN-GATE-UNKNOWN`. Advisory reports `unknown`.

3. **Q3 (proposed).** Distinct scalar shards need the same unit and additive integer numerator and denominator. Sum exactly and apply ALG-16 for zero denominator. A non-additive scalar yields `unknown` with `TN-HEALTH-INCOMPATIBLE` and reason `non-additive-scalar`, admits no scalar and earns no gate credit. Agree requires canonical normalized equality except advisory `sampled_runs` under Q8.

4. **Q4 (proposed).** All shards in a slot share its pinned format and tool. Admit all SARIF runs using Q10. Distinct selectors resolve to disjoint pinned paths or modules under Q11. Incomplete expected coverage is `unknown`.

5. **Q5 (proposed).** For matrix reduction only, union modules and directed edges before Tarjan and apply [health §2](health.md#2-health-evaluation-and-tamper-routing-alg-16) omission checks. For each cyclic SCC choose the fewest-edge directed cycle, including self-loops. Tie-break by ASCII lexicographic order after rotating each open cycle to its smallest sequence. Repeat its first vertex at the end. Health §2 still governs single-report witnesses.

6. **Q6 (proposed).** Reuse `reduceHealthReports(pinnedCheck, checkedSubject, reports)` and the same result shape. Incremental collection may cache admitted inputs; it has no separate public entry point. Finalize only once the pinned set can be evaluated for completeness.

7. **Q7 (proposed).** Arrival order is not public. Sort shard IDs and slot IDs as ASCII, then by numeric run and sample indexes where applicable. Canonically order normalized findings and routed diagnostics. Full and incremental reduction of the same admitted observations produce identical output bytes.

8. **Q8 (Owner decision, 2026-12-11).** For `matrix-agree` with advisory scalar `sampled_runs`, concatenate normalized `samples` arrays of JSON objects in Q7 order. A repeated `(shard_id, slot, run_index, sample_index)` with identical bytes is a retry, conflicting bytes refuse admission, and equal values at distinct positions remain distinct. Samples give no aggregate scalar or gate credit. The packet defines this exception for agree; the protected p04 fixture is evaluated as agree without changing its published file. No new overlap rule applies, and equal or overlapping distinct selectors remain refused under Q11.

9. **Q9 (proposed).** Match primary reports to `report` and secondary reports to their pinned ASCII slot IDs, never to arrival order. Sort secondary output by ID and keep slots independent. Refuse undeclared or duplicate-conflicting bindings under Q2.

10. **Q10 (proposed).** Normalize all SARIF runs for each admitted shard per health §1, validating its pinned scope, tool and completeness before combining. Apply raw and aggregate limits before the union of exact ALG-16 locations. Distinct uses the union across disjoint admitted scopes; agree first forms the per-shard normalized union and compares those values.

11. **Q11 (proposed).** Resolve distinct selectors against the same pinned expected paths or module IDs. A nonempty intersection is refused with reason `overlapping-selector` per Q2. Equal scope is allowed in agree.

12. **Q12 (proposed).** A scalar is additive only when each shard provides additive integer components with a shared unit and the same declared sum-of-components metric over the disjoint population. A bare score, percentile, pre-averaged ratio or explicit non-additive marker cannot be inferred to be additive. Apply Q3.

## 6. Automatic baseline tightening

> **Needs Owner approval for CP-0062.**

1. **Q1 (proposed).** Reviewed floor: `<target>:.tenet/health-baseline.json`. Active overlay: `refs/tenet/records:health/baseline.json` with `{schema_version: 1, main_commit, floor_sha256, health_basis_digest, snapshot_sha256, entries}` and per-entry `reset_seq`. Define `body = {schema_version: 1, repository, main_commit, floor_sha256, health_basis_digest, entries, predecessor_sha256}`. Set `subject_digest` to `sha256:` plus SHA-256 hex of RFC 8785 `{repository, commit: main_commit}` and `id` to `health-baseline-` plus SHA-256 hex of RFC 8785 `body`. Sign `{...body, subject_digest, id}` using CP-0046 and store it at `refs/tenet/evidence/<subject_digest>/<id>.json` from `signReceipt().envelope.store_path`. `snapshot_sha256` and `predecessor_sha256` are `sha256:` plus lowercase SHA-256 hex of the complete canonical unsigned receipt including `id` and `subject_digest`, excluding the signing envelope. Resolve predecessor digests across subjects and verify every envelope with `verifyReceipt`. Only a reviewed-floor bootstrap has a null predecessor. Only successful records-ref CAS activates an overlay.

2. **Q2 (proposed).** An authorized default-branch `change-policy` commit advances only the reset key’s `reset_seq` by one and sets its floor. Legacy epoch defaults to zero. Tool, version, config or scope drift needs a reset. The recorder verifies approval and uses CAS. Siblings stay intact. Within an epoch scalars tighten in their configured direction and finding allowances can only decrease.

3. **Q3 (proposed).** Recover only a unique verified descendant chain from the active snapshot or reviewed bootstrap anchor. Verify links, signer, policy, approvals, floor, ancestry and monotonicity before replay through CAS. No eligible anchored chain or multiple eligible children leaves recovery `unknown` and preserves the overlay. Missing or invalid evidence uses `TN-HEALTH-PROVENANCE`; multiple verified children use `TN-HEALTH-RECOVERY-CONFLICT` pending an approved `change-policy` choosing the anchor and child or supplying a fresh floor.

4. **Q4 (proposed).** Hash RFC 8785 `{limits, expiries}`. Map stable indicator keys to reduced rational scalar limits with positive denominator and decimal-string terms, or positive per-fingerprint allowances. Map stable waiver IDs to UTC expiry instants. Epoch, predecessor, ref, commit, signature, clock and run metadata stay outside the digest and are checked separately where required.

5. **Q5 (proposed).** Every write and retry requires the protected default-branch tip, exact policy and subject, valid CP-0046 proof, complete enforce-eligible `holding` or `improved` evidence, no waiver and a compatible epoch. Tighten area scalars and eligible area or touched-file finding sets. Refuse a same-epoch rise in a proposed finding allowance (`TN-HEALTH-INCOMPATIBLE`). Apply equal or lower proposals and preserve omitted keys. CAS compares records tip, floor and epochs. Re-read and recompute on loss, with eight retries per CI §4. Exhaustion uses `TN-HEALTH-CAS-STALE`. Unbumped epochs use `TN-HEALTH-CONFIG-CHANGED`. Refusals keep the overlay. The `detail` variable is RFC 8785 `{reason, main_commit, records_tip, key}` with nullable `key`.

6. **Q6 (proposed).** Apply Q5 before comparing retry metadata. An ineligible same-commit retry leaves the overlay unchanged and earns no new evidence credit. An identical already-active eligible result is idempotent. An approved reset is a distinct transition under Q2 and does not excuse an ineligible tighten.

7. **Q7 (proposed).** A non-null predecessor that fails `^sha256:[0-9a-f]{64}$` is refused with `TN-HEALTH-PROVENANCE` and reason `invalid-predecessor`. A well-formed digest is an older valid ancestor only after its receipt hashes to it and the Q3 checks connect it to the active anchor by verified predecessor links. A valid ancestor alone cannot replace the current overlay.

8. **Q8 (proposed).** Use Q7 to find the active anchor. Skip verified ancestors already included. Recover a unique eligible descendant using a fresh CAS against the current records tip. A newer Git records tip by itself does not invalidate a linked snapshot. A divergent, unverified or non-descendant snapshot cannot overwrite the active overlay.

9. **Q9 (proposed).** Apply the exact projection in Q4. A predecessor and mutable run or attempt fields never change the digest for identical limits and expiries.

10. **Q10 (proposed).** Apply every Q5 prerequisite before all CAS branches, including the same-commit branch in Q6. A gate failure causes no write.

11. **Q11 (proposed).** On a race, re-read tip, floor and epochs and recompute from the current overlay under Q5. The narrower admitted same-epoch allowance wins regardless of arrival order, unmentioned siblings survive, and an older epoch cannot overwrite a later reset.

**Proposed CP-0062 diagnostic registrations, needs Owner approval under contracts §13.** Both findings refuse the requested baseline write or recovery, preserve the active overlay and give the attempted operation exit 1. Read-only checks against a previously active overlay are unaffected.

- `TN-HEALTH-RECOVERY-CONFLICT`. Message `Multiple signed health baseline snapshots continue predecessor {predecessor}.` Fix `Record an approved change-policy decision choosing a verified child of {predecessor}, or record a fresh reviewed floor.`
- `TN-HEALTH-CAS-STALE`. Message `Health baseline update could not advance records tip {records_tip} for {main_commit}.` Fix `Re-run the protected default-branch check against the current records tip and reviewed floor.`
