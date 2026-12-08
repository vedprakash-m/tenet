---
tenet: {spec: 1, doc: tech-spec, level: L2, version: "0.1", owner: ved}
sections:
  _preamble: {state: draft, digest: null, flags: []}
  cp-0060-durability: {state: draft, digest: null, flags: []}
  cp-0061-matrix-and-multi-run-reduction: {state: draft, digest: null, flags: []}
  cp-0062-automatic-baseline-tightening: {state: draft, digest: null, flags: []}
  cp-0065-paired-hunk-finding-ratchet: {state: draft, digest: null, flags: []}
---
# Tenet technical specification: health follow-on decisions

> Draft decision brief for the Owner. The linked edits in [health.md](health.md) and [plan 0.1.x](../plan/0.1.x.md#build-contracts) are pending approval. Builders remain gated on that approval and acceptance of the independent cases.

Questions follow the original four `QUESTIONS.md` files in [PR #147](https://github.com/vedprakash-m/tenet/pull/147). Marks compare [cases at 515d034](https://github.com/vedprakash-m/tenet/tree/515d034b0a43ac71f925c8920120b0f0863712b3/pkg/conformance) unless a note names Sonnet's reviewed head. Each rule appears in the linked health section. Register the two proposed CP-0062 codes under contracts §13 and the message registry after approval.

## CP-0060. Durability

### 1. What exact `durability-state.json` fields and unit of `uncertain_lines` are normative?

**Proposed text**

> Cache `.tenet/durability-state.json` as `{schema_version: 1, processed_head, as_of, commits, open_lines, outcomes, gaps}`. `commits[sha]` is `{integrated_at, time_source: "receipt" | "git", work_id, agent_definition, work_type, attribution_revision}` with nullable attribution fields. `open_lines[path][]` is `{line, origin_commit, origin_path, origin_line, integrated_at}`. `outcomes[]` is `{origin_commit, origin_path, origin_line, changed_in, kind: "rewritten" | "reverted"}`. `gaps[]` is `{from_commit, to_commit, path, reason, uncertain_lines}` with nullable path and count. `tenet board --durability [--json]` reports `{as_of, processed_head, complete, cohorts, gaps}`. Cohorts carry `{agent_definition, work_type, eligible_lines, rewritten_lines, reverted_lines, uncertain_lines}`. Deduplicate `(origin_commit, origin_path, origin_line)`. Unknown counts are `null`. Gaps set `complete: false`, exit 0.

**Placement** · [health.md §4](health.md#4-durability)

changes independent case `n01-incomplete-span` · changes independent case `n02-oversize-touched-path` · changes independent case `n03-conflicting-attribution` · changes independent case `p01-30-day-window` · changes independent case `p02-same-day-cutoff` · changes independent case `p03-dated-gap`.

changes independent case `p04-delayed-integration` · changes independent case `p05-delayed-human-agent-backfill` · changes independent case `p06-rename-plus-rewrite` · changes independent case `p07-over250-commits` · changes independent case `p08-revert-in-window` · changes independent case `p09-outside-window`. These case summaries expect a `status` field.

**New diagnostics** · None.

**Alternatives and recommendation** · Use only day totals, or make incomplete cohorts an error. Retain origin IDs and report gaps in the view so consumers can distinguish partial evidence from a measured zero.

### 2. If `work.integrated` arrives late, does it replace the fallback Git committer time for the 30-day cutoff, and for which lineage fields?

**Proposed text**

> An accepted `work.integrated` naming the integration commit replaces its Git committer time. Update `commits[sha].integrated_at`, `time_source` and matching open-line times. Recompute cohorts and outcome ages on both sides. Keep origin IDs and first-parent order. Record ambiguous bindings as gaps.

changes independent case `p04-delayed-integration`. The accepted receipt moves the origin into the cohort window.

**Placement** · [health.md §4](health.md#4-durability)

changes independent case `n03-conflicting-attribution`.

**New diagnostics** · None.

**Alternatives and recommendation** · Pin the first timestamp seen, or order replay by receipt time. Replace the fallback for counting while retaining Git topology so receipt arrival order cannot change replay.

### 3. How are delayed human-to-agent and agent-to-human attribution backfills resolved when one origin commit has conflicting records?

**Proposed text**

> Bind CP-0037 revisions to origin commit and work. Supersede in either direction and deduplicate retries. Competing heads produce an `attribution-conflict` gap. Count known affected origins as uncertain in the unknown-attribution cohort until a revision resolves all heads.

**Placement** · [health.md §4](health.md#4-durability)

changes independent case `n02-oversize-touched-path`.

**New diagnostics** · None.

**Alternatives and recommendation** · Choose newest receipt time or prefer one attribution type. Use explicit supersession so replay order and attribution category cannot settle conflicts.

### 4. Is a 20,001-line changed path the exact oversize threshold, or should the threshold remain unbounded until the implementation defines it?

**Proposed text**

> A touched text path is oversize when either blob exceeds 20,000 logical lines. A terminal newline adds no line. Record an `oversize-path` gap for the step and path. Count known affected origins once. If any affected origins are unenumerable, use `uncertain_lines: null`, also for missing spans or binary lineage.

**Placement** · [health.md §4](health.md#4-durability)

At Sonnet's reviewed head `2d72e64`, this changes independent case `p01-30-day-window` · changes independent case `p02-same-day-cutoff` · changes independent case `n02-oversize-touched-path` · changes independent case `n03-conflicting-attribution`. #147 has since redated those origins into the window.

**New diagnostics** · None.

**Alternatives and recommendation** · Choose a byte cap or leave the cap unbounded. Use the packet's inclusive 20,000-line boundary for predictable cost and portable cases.

### 5. Does a rename plus rewrite count as one rewrite or as both rename and rewrite for the durability cohort?

**Proposed text**

> Carry origins across ALG-15 renames, including across areas. Count the first changed or removed origin once. Mark it `reverted` only if the first-parent commit has exactly one `This reverts commit <full-sha>.` line naming the origin and an inverse hunk confirms it. Other changes or removals are `rewritten`.

**Placement** · [health.md §4](health.md#4-durability)

**New diagnostics** · None.

**Alternatives and recommendation** · Count rename as its own churn event or count every rewrite. Use the first content outcome per origin so file moves do not change the R-178 population.

### 6. Must full and incremental reducers emit byte-identical cohorts, and when must the 30-day and 60-day windows move relative to a late receipt?

**Proposed text**

> For equal head, `as_of` and accepted evidence, full and incremental RFC 8785 `{cohorts, gaps}` bytes match. Sort cohorts by agent then work type, null first, and gaps by first-parent step, path and reason. UTC elapsed-time windows include both endpoints: origins `[as_of - 60d, as_of - 30d]`, outcomes `[origin_time, origin_time + 30d]`. Late evidence changes resolved times at fixed `as_of`. Retain open origins 45 days. Replay from before older affected origins, page history fully, rebuild after a non-ancestor head, and disclose missing spans.

**Placement** · [health.md §4](health.md#4-durability)

**New diagnostics** · None.

**Alternatives and recommendation** · Advance the clock to receipt arrival or compare unordered totals. Freeze the clock for equivalence and replay affected history to recover line origins beyond the cache horizon.

## CP-0061. Matrix and multi-run reduction

### 1. Which exact fields are required in `checks.<name>.matrix.shards[]`: `job`, `index`, `scope_globs`, and `required`?

**Proposed text**

> For matrix checks this extends §1. Require `mode: "matrix-agree" | "matrix-distinct"` and nonempty `shards`. Each shard needs unique ASCII `id` and pinned `job`. Omit `index` only for one execution. Require `scope_globs` for distinct and default to indicator scope for agree. `required` defaults true. Missing optional shards must leave full expected coverage. Bind reports by `(check, shard_id, slot)`. `slot` defaults to `report`. `checks.<name>.health_reports[]` entries are `{id, format, indicators}`. Each indicator consumes one pinned slot.

**Placement** · [health.md §5](health.md#5-matrix-and-multi-run-reduction)

changes independent case `n01-missing-last-shard` · changes independent case `n02-extra-or-unknown-shard` · changes independent case `n03-swapped-scope` · changes independent case `n04-conflicting-payload` · changes independent case `n05-matrix-without-manifest` · changes independent case `n06-overlapping-selectors`.

**New diagnostics** · None.

**Alternatives and recommendation** · Infer shards from received jobs or make every field required. Pin the manifest and use defaults only where they cannot change authority or the evaluated population.

### 2. What exact diagnostic names and JSON shapes must distinguish missing, unknown, swapped-scope, overlapping-selector, and conflicting-payload failures?

**Proposed text**

> Use a finding with `detail` containing RFC 8785 `{check, reason, shard_ids, slot}` with unique sorted IDs. Route `missing-shard` to `TN-REPORT-MISSING`, route `unknown-shard`, `overlapping-selector` and `conflicting-payload` to `TN-HEALTH-INCOMPATIBLE`, and route `swapped-scope` to `TN-HEALTH-PROVENANCE`. Use `TN-REPORT-MALFORMED` for malformed reports and `TN-POLICY-SCHEMA` for an invalid or absent pinned manifest. No result is admitted. Applicable enforcement blocks with `TN-GATE-UNKNOWN`. Advisory reports `unknown`.

**Placement** · [health.md §5](health.md#5-matrix-and-multi-run-reduction)

**New diagnostics** · None. Reuse `TN-REPORT-MISSING`, `TN-HEALTH-INCOMPATIBLE`, `TN-HEALTH-PROVENANCE`, `TN-REPORT-MALFORMED`, `TN-POLICY-SCHEMA` and `TN-GATE-UNKNOWN` as specified.

**Alternatives and recommendation** · Give every reason its own code or use one generic error with free text. Keep code families stable and put fixture-exact distinctions in machine-readable detail.

### 3. How are non-additive scalar kinds handled in `matrix-distinct`: refuse them, use a declared reducer, or mark them unknown?

**Proposed text**

> Distinct scalar shards need equal units and additive integer numerator and denominator. Sum exactly and use ALG-16 for zero denominator. Reject non-additive inputs with `TN-HEALTH-INCOMPATIBLE`, reason `non-additive-scalar`. Agree uses canonical normalized equality, except advisory `sampled_runs` concatenates in `(shard, slot, run index, sample index)` order.

changes independent case `n07-nonadditive-scalar`. The reducer refuses this input with a defined reason.

**Placement** · [health.md §5](health.md#5-matrix-and-multi-run-reduction)

**New diagnostics** · None. Reuse `TN-HEALTH-INCOMPATIBLE`.

**Alternatives and recommendation** · Permit pluggable reducers or average per-shard ratios. Require additive components so partitioning cannot alter the result or conceal a regression.

### 4. When one shard reports SARIF and another reports a native health report, can they compose, or must every shard use the same format?

**Proposed text**

> All shards in one slot share its pinned format and tool. Admit all SARIF runs via §1. Apply raw and aggregate limits before taking the union of exact ALG-16 finding locations and counting occurrences. Distinct selectors resolve to disjoint pinned paths or modules. Incomplete expected coverage resolves `unknown`.

**Placement** · [health.md §5](health.md#5-matrix-and-multi-run-reduction)

**New diagnostics** · None.

**Alternatives and recommendation** · Compose any reports that normalize to similar shapes. Pin format per slot to keep admission rules and coverage interpretation stable.

### 5. What is the canonical cycle witness when one cross-shard SCC has multiple shortest cycles?

**Proposed text**

> Union modules and directed edges before Tarjan and apply §2 omission checks. For each cyclic SCC choose the fewest-edge directed cycle, including self-loops. Tie-break by ASCII lexicographic order after rotating each open cycle to its smallest sequence. Repeat its first vertex at the end of the witness.

**Placement** · [health.md §5](health.md#5-matrix-and-multi-run-reduction)

**New diagnostics** · None.

**Alternatives and recommendation** · Use the first cycle encountered by Tarjan or anchor at the least module even if that lengthens the witness. Use global shortest length followed by canonical rotation for stable, concise evidence.

## CP-0062. Automatic baseline tightening

### 1. What exact file and ref paths hold the monotonic baseline, signed snapshot, and predecessor chain for CAS recovery?

**Proposed text**

> Reviewed floor: `<target>:.tenet/health-baseline.json`. Active overlay: `refs/tenet/records:health/baseline.json` with `{schema_version: 1, main_commit, floor_sha256, health_basis_digest, snapshot_sha256, entries}` and per-entry `reset_seq`. Require CP-0046 for writes and recovery. Store signed `{schema_version: 1, main_commit, floor_sha256, health_basis_digest, entries, predecessor_sha256}` at `refs/tenet/evidence/<subject-digest>/<snapshot_sha256>.json`. Per CI §5, the ID is the lowercase SHA-256 hex of the RFC 8785 payload. Resolve predecessors across subjects by digest. Only a reviewed-floor bootstrap has a null predecessor. Only successful records-ref CAS activates an overlay.

**Placement** · [health.md §6](health.md#6-automatic-baseline-tightening)

**New diagnostics** · None.

**Alternatives and recommendation** · Store a separate mutable snapshot branch or ship a write-only unsigned subset. Use the existing records and signed evidence stores and keep the alpha.2 dependency explicit.

### 2. Which actor or decision authorizes a `reset_seq` bump and a change-policy reset?

**Proposed text**

> An authorized default-branch `change-policy` commit advances only the reset key's `reset_seq` by one and sets its floor. Legacy epoch defaults to zero. Tool, version, config or scope drift needs a reset. The recorder verifies approval and uses CAS. Siblings stay intact. Within an epoch scalars tighten in their configured direction and finding allowances can only decrease.

**Placement** · [health.md §6](health.md#6-automatic-baseline-tightening)

**New diagnostics** · None.

**Alternatives and recommendation** · Allow the recorder to infer resets from configuration drift or require a global epoch. Use an explicit per-key transition so an approval has a narrow, auditable effect.

### 3. When two signed orphans exist for one `main_commit`, is recovery explicitly ambiguous until an Owner decision, or does a deterministic predecessor choose the winner?

**Proposed text**

> Recover the unique verified descendant chain from the active snapshot or reviewed bootstrap anchor. Verify links, signer, policy, approvals, floor, ancestry and monotonicity before replay through CAS. Missing predecessor or invalid signature uses `TN-HEALTH-PROVENANCE`. Multiple eligible children use `TN-HEALTH-RECOVERY-CONFLICT` and preserve the overlay pending an approved `change-policy` choosing the anchor and child or supplying a fresh floor.

**Placement** · [health.md §6](health.md#6-automatic-baseline-tightening), with proposed diagnostic registration in [contracts §13](contracts.md#13-error-codes)

changes independent case `n04-signed-orphan-recovery`.

**New diagnostics** · `TN-HEALTH-RECOVERY-CONFLICT`. Message `Multiple signed health baseline snapshots continue predecessor {predecessor}.` Fix `Record an approved change-policy decision choosing a verified child of {predecessor}, or record a fresh reviewed floor.`

**Alternatives and recommendation** · Choose the newest signature or lexicographically first digest. Require a unique verified chain or an explicit decision when equally authorized children disagree.

### 4. Which fields belong to `health_basis_digest` beyond limits and expiries, and is `predecessor_sha256` included in that digest?

**Proposed text**

> Hash RFC 8785 `{limits, expiries}`. Map stable indicator keys to reduced rational scalar limits with positive denominator and decimal-string terms, or positive per-fingerprint allowances. Map stable waiver IDs to UTC expiry instants. Epoch, predecessor, ref, commit, signature, clock and run metadata stay outside the digest and are verified separately where required.

**Placement** · [health.md §6](health.md#6-automatic-baseline-tightening)

**New diagnostics** · None.

**Alternatives and recommendation** · Hash the complete overlay or include the chain and epoch as comparison inputs. Hash effective limits and expiries so a recorded retry or metadata-only change cannot alter the semantic basis.

### 5. What exact diagnostic codes and retry state are required for stale CAS, missing reset epoch, sibling-key expansion, and signed-orphan ambiguity?

**Proposed text**

> Every write and retry requires the protected default-branch tip, exact policy and subject, valid CP-0046 proof, complete enforce-eligible `holding` or `improved` evidence, no waiver and a compatible epoch. Tighten area scalars and eligible area or touched-file finding sets. Refuse any same-epoch rise in a proposed finding allowance (`TN-HEALTH-INCOMPATIBLE`). Apply equal or lower proposals and preserve omitted keys. CAS compares records tip, floor and epochs. Re-read and recompute on loss, with eight retries per CI §4. Exhaustion uses `TN-HEALTH-CAS-STALE`. Unbumped epochs use `TN-HEALTH-CONFIG-CHANGED`. Refusals keep the overlay. `detail` is RFC 8785 `{reason, main_commit, records_tip, key}` with nullable `key`.

**Placement** · [health.md §6](health.md#6-automatic-baseline-tightening), with proposed diagnostic registration in [contracts §13](contracts.md#13-error-codes)

changes independent case `n01-stale-predecessor`.

**New diagnostics** · `TN-HEALTH-CAS-STALE`. Message `Health baseline update could not advance records tip {records_tip} for {main_commit}.` Fix `Re-run the protected default-branch check against the current records tip and reviewed floor.` Also use `TN-HEALTH-RECOVERY-CONFLICT` from CP-0062 question 3.

**Alternatives and recommendation** · Retry the original payload blindly or treat a same-commit rerun as privileged. Re-read authority and semantic state on every attempt so retries cannot roll back an approved reset.

## CP-0065. Paired-hunk finding ratchet

### 1. What exact committed source owns the old occurrence map: `health-input.json`, an evidence ref, or the health bundle?

**Proposed text**

> `health-input.json` defines `paired_hunks`. The admitted bundle carries it and both reports. Rebuild and verify the map from raw reports and ALG-15 for the compared commits. Use target policy and coverage, never a PR-tracked map or mutable ref.

**Placement** · [health.md §7](health.md#7-paired-hunk-finding-ratchet)

changes independent case `n02-wrong-base-evidence` · changes independent case `n03-absent-base-evidence`.

**New diagnostics** · None.

**Alternatives and recommendation** · Put occurrences in PR-tracked input or look them up through a mutable ref. Carry them in the evaluated bundle so replays use the same admitted evidence.

### 2. Which report and scope digests bind the base occurrence map to `base_commit`, `tested_commit`, and `check`?

**Proposed text**

> `paired_hunks` is `{base_commit, tested_commit, target_commit, check, scope_digest, base_report_sha256, tested_report_sha256, hunks}`. `base_commit` is the ALG-15 merge base of target and tested commits. Hash exact raw report bytes and bind each report subject to its commit and the same check. Use the target ALG-16 `touched_lines` scope digest, tool, format, config, expected complete coverage and allowances.

**Placement** · [health.md §7](health.md#7-paired-hunk-finding-ratchet)

**New diagnostics** · None.

**Alternatives and recommendation** · Use the latest target tip as the old subject even when ALG-15 diffed its merge base. Bind old evidence to the exact old blob coordinates and keep target policy and allowances pinned to the target.

### 3. What exact diagnostic code should be used when old evidence is absent or points at a wrong base?

**Proposed text**

> Old-evidence failures use `TN-HEALTH-PROVENANCE` with `detail` containing RFC 8785 `{check, reason, expected_base, actual_base}`. Reasons are `missing-base-report`, `stale-base-report`, `wrong-base-report`, `base-digest-mismatch`, and `incomplete-base-report`. An absent `actual_base` is null. Applicable paired enforcement is `unknown` and blocks via `TN-GATE-UNKNOWN`. Advisory may display tested findings without paired credit.

**Placement** · [health.md §7](health.md#7-paired-hunk-finding-ratchet)

**New diagnostics** · None. Reuse `TN-HEALTH-PROVENANCE` and `TN-GATE-UNKNOWN`.

**Alternatives and recommendation** · Give missing and wrong-base evidence new codes or silently fall back to an unpaired pass. Reuse provenance and return a missing-authority outcome for enforcement.

### 4. How are one-to-one matches represented for duplicate `fp_key` values at the same or different locations?

**Proposed text**

> Deduplicate exact ALG-16 locations. Within `(hunk, fp_key)` pair in sorted occurrence order and emit `{hunk_id, old_index, new_index}` with zero-based indexes. Cap each fingerprint's credit across hunks by its target allowance, spending in hunk order. Every unpaired or uncredited in-scope new occurrence contributes one to excess against `max_new`. Old occurrences outside the old hunk earn no credit.

**Placement** · [health.md §7](health.md#7-paired-hunk-finding-ratchet)

**New diagnostics** · None.

**Alternatives and recommendation** · Aggregate duplicates by fingerprint before admitting locations or match across hunks by nearest line. Use location-aware multisets and an explicit credit cap so one baseline occurrence cannot hide multiple new ones.

### 5. Should `old` and `new` hunk maps include exact `old_start`, `old_end`, `new_start`, `new_end`, `symbol`, and `snippet_hash`, or is the stub's narrower set sufficient?

**Proposed text**

> A hunk is `{hunk_id, old_path, new_path, old_start, old_end, new_start, new_end, old, new}`. ALG-15 ranges are `[start, start + count)` for positive count and `[start + 1, start + 1)` for zero. Sort by old path, new path, old start, new start, old end and new end. Sort path UTF-8 bytes with null first. IDs are zero-based. Occurrences are `{rule_id, fp_key, line, end_line, symbol, snippet_hash}` with inclusive lines and nullable `symbol`. Sort by line, end line, rule, symbol and snippet hash. Assign spans to their first overlapping hunk. For same-area renames hash old locations with the new path and use the maximum of both pathname allowances. Cross-area renames earn no credit. Ignore shift-only lines and deletions with no tested occurrence.

**Placement** · [health.md §7](health.md#7-paired-hunk-finding-ratchet)

**New diagnostics** · None.

**Alternatives and recommendation** · Carry only a hash and line, or compare report-chosen hunk IDs. Carry the canonical coordinates and fingerprint inputs so admission can reproduce scope and refuse swapped locations.

### 6. Before CP-0061/CP-0064 exist, how should paired hunk evidence reject matrix or protected-supervision uncertainty rather than pass it?

**Proposed text**

> Exception to §§2–3: target-pinned `paired_hunks: true` lifts the `touched_lines` finding cap for one complete authoritative report and single run per side. Matrix or multiple slots use `TN-HEALTH-INCOMPATIBLE`. Required protected supervision or unproved coverage under the core honest limit yields `unknown`, with no gate credit. Unopted indicators stay advisory.

**Placement** · [health.md §7](health.md#7-paired-hunk-finding-ratchet)

**New diagnostics** · None. Reuse `TN-HEALTH-INCOMPATIBLE` and `TN-GATE-UNKNOWN`.

**Alternatives and recommendation** · Accept whatever shards or receipts are available, or wait for both follow-ons before supporting any pairing. Enable the independently provable single-report case and fail closed on stronger claims.
