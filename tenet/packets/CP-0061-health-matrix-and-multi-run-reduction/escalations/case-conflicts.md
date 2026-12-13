---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Escalation: CP-0061 case p04 remains on Owner hold

> Work item: `CP-0061` · Stop signal: `conflicting acceptance evidence` · Lowest level that can decide: `owner`

## What was attempted

- Built matrix admission and reduction (`src/verify/health-matrix.ts`, wired into `src/verify/health.ts` and `src/verify/bundle.ts`) using the proposed CP-0061 rules in merged PR #153.
- Ran every independent case in `pkg/conformance/health-cp-0061/` (PR #147, branch `flash/health-followon-cases` at `515d034`) through `test/health/cp-0061/conformance.test.ts`. All 14 cases were admitted; the cases that still carry unresolved or stale dependencies remain `todo` rather than being changed here.
- Reconciled the cases with merged [`health-followon-reduction.md` §5](../../../specs/tech-spec/health-followon-reduction.md#5-matrix-and-multi-run-reduction) and the linked [health §5](../../../specs/tech-spec/health.md#5-matrix-and-multi-run-reduction).

## Where it rubs

1. **Resolved: `n07-nonadditive-scalar`.** Merged §5 Q3 and Q12 now answer this case. Keep `unknown`, use `TN-HEALTH-INCOMPATIBLE` with reason `non-additive-scalar`, admit no normalized scalar and give no gate credit. The implementation matches that proposed result. The independent case still has its former expectation, so this packet does not edit or weaken it.
2. **Resolved: incremental entry point and arrival order.** Merged §5 Q6 reuses `reduceHealthReports(pinnedCheck, checkedSubject, reports)` and Q7 makes arrival order non-public with canonical output. The implementation has the one public entry point and canonicalizes shard order and findings, so the former `p07` question and `p08` Q7 dependency are answered.
3. **Owner hold: `p04-sampled-runs-samples`.** The case specifies equal `src/**` selectors under `matrix-distinct` and expects concatenated samples. Merged §5 Q11 refuses overlapping distinct selectors as `overlapping-selector`; Q8 permits sample concatenation only for advisory `sampled_runs` under `matrix-agree`. The case conflicts with both proposed rules. No mode, selector, schema or expected result is chosen here. See the separate [`sampled-runs-distinct.md`](sampled-runs-distinct.md) hold.

Interpretations the cases needed (no conflict, but not stated anywhere):

- The case files name failures by their own fields (`missing_shards`, `extra_shards`, `shard_id`, `shards`). The reducer reports §5 Q2's `detail: {check, reason, shard_ids, slot}`. The adapter maps one to the other, and a separate test pins each code and detail.
- A slot that no shard reported is skipped by the reducer. An indicator pinned to that slot then reports `TN-REPORT-MISSING`, so the primary `report` slot is not demanded when every indicator reads a secondary slot (`p05`).
- In both modes the reduced report deduplicates exact ALG-16 locations across SARIF runs and shards (§5 Q10), so `p06` yields one `K1`.
- Matrix architecture composition follows proposed §5 Q5, while single-report witnesses remain governed by health §2. For `p03` the current witness and the proposed matrix rule both give `A → B → A`.
- §5 Q2 says a refused shard set has no normalized value. Applicable enforcement separately blocks with `TN-GATE-UNKNOWN`. The build keeps the routed code (`TN-REPORT-MISSING`, `TN-HEALTH-INCOMPATIBLE`, `TN-HEALTH-PROVENANCE`, `TN-POLICY-SCHEMA`) on the `unknown` result, as CP-0039 does for single reports, and blocks when the indicator is mandatory.

## Merged-spec update (2026-12-10)

- #153 merged as `cfe8795` and answers CP-0061 Q1–Q12 in `health-followon-reduction.md` §5.
- `health.md` §5 links those matrix rules and keeps them marked **Needs Owner approval for CP-0061**.
- #147 removed `p07-incremental-equals-full` before landing, so 14 cases remain.
- `p08` is semantically resolved by §5 Q7. Its independent case still carries the old dependency, so it remains `todo` without changing `pkg/conformance`.
- `n07` is semantically resolved by §5 Q3 and Q12. Its independent expected result still reflects the prior Owner question, so it remains `todo` without changing `pkg/conformance`.

## Resolution

1. **Stop on `p04`:** leave the case, implementation, schemas and acceptance evidence unchanged. Await the Owner's decision before choosing a correction to `matrix-agree` or an explicit overlap exception under `matrix-distinct`.
2. Treat `n07` and `p08` as answered by the merged proposed §5 rules, but do not mark the proposed text approved and do not edit the independent cases in this PR.
3. No other CP-0061 case conflict remains open. Protected and proposed text retains the existing **Needs Owner approval** wording.

## Completeness checklist

- [x] Names the merged rules that resolve `n07` and `p08` and the approval status that remains
- [x] Names the one remaining stop signal and evidence (`p04-sampled-runs-samples`)
- [x] Names the lowest level (`owner`) that can resolve it
- [x] Lists `stop` as the first option
