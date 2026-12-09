# CP-0060 implementation handoff

This implementation follows the CP-0060 recommendations in PR #153 as **provisional** dependencies. The recommendations are not approved higher documents and no higher specification was changed.

## Provisional dependencies

1. **State and public schema:** `.tenet/durability-state.json` has `{schema_version, processed_head, as_of, commits, open_lines, outcomes, gaps}`. Commit records, open-line origins and first outcomes use the proposed fields. Public IDs, schema shape and the `{as_of, processed_head, complete, cohorts, gaps}` view shape remain provisional.
2. **Receipts:** An accepted `work.integrated` receipt naming one integration commit supersedes that commit's Git committer time, updates matching open-line times and causes fixed-clock cohort/outcome recomputation. An absent or multiply matching binding is an `ambiguous-integration-binding` gap.
3. **Attribution:** Delayed human-to-agent and agent-to-human revisions supersede explicitly and retries deduplicate. Competing live heads create `attribution-conflict`; known affected origins are counted once in the unknown-attribution cohort until resolved.
4. **Oversize coverage:** Either blob with more than 20,000 logical lines makes a touched text path an `oversize-path` gap. A terminal newline adds no logical line. Known affected origins are counted once; missing, binary or otherwise unenumerable lineage carries a null count.
5. **Rename and churn:** Open origins carry across ALG-15 rename handling. The first changed or removed origin is counted once. It is `reverted` only with exactly one matching `This reverts commit <full-sha>.` line and an inverse hunk; other change is `rewritten`.
6. **Windows and determinism:** UTC elapsed-time windows include both endpoints: origins `[as_of-60d, as_of-30d]` and outcomes `[origin, origin+30d]`. Cohorts sort agent definition then work type with null first; gaps sort step, path and reason. At equal head, clock and evidence, full and incremental `{cohorts,gaps}` use byte-identical RFC 8785 values.
7. **Replay and history:** Open origins are retained at least through the proposed 45-day receipt horizon, late evidence replays at fixed `as_of`, first-parent history is paged in full, a non-ancestor processed head rebuilds with a `non-ancestor-history-rebuild` gap, and missing spans are disclosed. Gaps make `complete: false` and remain exit 0.
8. **Inputs:** CP-0039 supplies `ALG-15` first-parent diff semantics and CP-0037 supplies provisional attribution fields `{work_id, integration_commit, agent_definition, work_type, attribution_revision}` plus explicit supersession.

## Independent-case treatment

The test suite reads PR #147 `515d034b0a43ac71f925c8920120b0f0863712b3` in place and does not edit `pkg/conformance/health-cp-0060/**`. PR #153 changes these legacy summaries:

- `n01-incomplete-span`: unknown lineage count remains `null`, while affected known origins remain visible in the cohort.
- `n03-conflicting-attribution`: known affected origins are uncertain in the unknown-attribution cohort.
- `p04-delayed-integration`: the accepted receipt is authoritative and the line enters the fixed-window cohort.
- `p07-over250-commits`: full paged history is consumed without a truncation gap.

No unresolved CP-0060 decision remains under those recommendations, so no packet escalation was needed. CP-0037 attribution admission, public identifiers, schema publication and partial-coverage policy still require Owner approval before becoming non-provisional.
