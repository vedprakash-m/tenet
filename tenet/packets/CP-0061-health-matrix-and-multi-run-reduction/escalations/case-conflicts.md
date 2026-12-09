---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Escalation: two CP-0061 cases disagree with the proposed answers, and two questions stay open

> Work item: `CP-0061` · Stop signal: `conflicting requirements` · Lowest level that can decide: `owner`

## What was attempted

- Built matrix admission and reduction (`src/verify/health-matrix.ts`, wired into `src/verify/health.ts` and `src/verify/bundle.ts`) using the recommended answers in the unapproved decision brief, PR #153 (`tenet/specs/tech-spec/health-followon-decisions.md`, CP-0061 §§1–5).
- Ran every independent case in `pkg/conformance/health-cp-0061/` (PR #147, branch `flash/health-followon-cases` at `515d034`) through `test/health/cp-0061/conformance.test.ts`. Thirteen cases pass. Two run as `todo` because their expected result contradicts #153 or needs a field the report formats do not have.

## Where it rubs

1. **`n07-nonadditive-scalar`.** The case expects `{"status": "unknown", "reason": "non-additive scalar requires owner decision"}`. #153 CP-0061 §3 says: "Reject non-additive inputs with `TN-HEALTH-INCOMPATIBLE`, reason `non-additive-scalar`." The build refuses with `TN-HEALTH-INCOMPATIBLE`. At the indicator, that leaves the status `unknown` with no gate credit, but the reducer's own result is a refusal and its text differs from the case.
2. **`p04-sampled-runs-samples`.** The case runs `matrix-distinct` with two shards whose selectors are both `src/**`, and expects the samples of both runs concatenated. Two things block it:
   - #153 CP-0061 §4 says "Distinct selectors resolve to disjoint pinned paths or modules", and `n06-overlapping-selectors` expects equal selectors to be refused. So under #153, this input is refused as `overlapping-selector`.
   - #153 §3 allows sample concatenation only for "advisory `sampled_runs`" under `matrix-agree`. Neither `health-input.json` nor the parsed health report has a `samples` field, so there is nothing to concatenate. Adding one is a schema change neither the contract nor #153 defines.
3. **Open questions #153 does not answer.** `QUESTIONS.md` items 6 and 7 (the first pair so numbered) ask whether incremental reduction has its own public entry point, and whether shard arrival order is part of the public result. The build has one entry point, `reduceHealthReports`. Its result never depends on arrival order: it sorts shards by ID and findings canonically. The `p07` and `p08` checks compare a prefix fold and a reversed replay against full reduction. An extra test checks every rotation of every case.

Interpretations the cases needed (no conflict, but not stated anywhere):

- The case files name failures by their own fields (`missing_shards`, `extra_shards`, `shard_id`, `shards`). The reducer reports #153 §2's `detail: {check, reason, shard_ids, slot}`. The adapter maps one to the other, and a separate test pins each code and detail.
- A slot that no shard reported is skipped by the reducer. An indicator pinned to that slot then reports `TN-REPORT-MISSING`, so the primary `report` slot is not demanded when every indicator reads a secondary slot (`p05`).
- In both modes the reduced report deduplicates exact ALG-16 locations across SARIF runs and shards (#153 §4, "union of exact ALG-16 finding locations"), so `p06` yields one `K1`.
- The cycle witness is the existing `cycleWitness` from CP-0039. #153 §5 proposes a different canonical rule (shortest cycle, then smallest rotation). For `p03` both give `A → B → A`. The existing evaluator is left unchanged, as health §2 still describes it.
- #153 §2 says a refused shard set gives "Applicable enforcement blocks with `TN-GATE-UNKNOWN`". The build keeps the routed code (`TN-REPORT-MISSING`, `TN-HEALTH-INCOMPATIBLE`, `TN-HEALTH-PROVENANCE`, `TN-POLICY-SCHEMA`) on the `unknown` result, as CP-0039 does for single reports, and blocks when the indicator is mandatory.

## Update after #147 landed on main (2026-12-09)

- #147 removed `p07-incremental-equals-full` before landing, so 14 cases remain and the case-count assertion now expects 14.
- `p08-shard-order-invariance` now expects `depends_on: CP-0061 Q7` alongside the same reduced value. The build's result is order-invariant (item 3 above), but Q7 is unanswered, so `p08` runs as `todo` with the case unchanged.

## Resolution

1. Stop: keep the two cases as `todo` and the PR unmerged on these points until decided.
2. Approve #153 CP-0061 §§3–4 as written, change `n07` to expect a refusal with `TN-HEALTH-INCOMPATIBLE`, and change `p04` to `matrix-agree` with a `samples` field defined in `health-input.json`.
3. Keep the cases and amend #153: let non-additive scalars resolve `unknown` without a refusal, and allow overlapping selectors for `sampled_runs` under `matrix-distinct`.

## Completeness checklist

- [x] Quotes exact conflicting specification lines with their IDs (`R-175`, #153 CP-0061 §§2–5, health §2)
- [x] Names the stop signal and evidence (`test/health/cp-0061/conformance.test.ts` todo entries)
- [x] Names the lowest level (`owner`) that can resolve it
- [x] Lists `stop` as the first option
