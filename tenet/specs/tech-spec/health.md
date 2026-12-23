---
tenet: {spec: 1, doc: tech-spec, level: L2, version: "0.1", owner: ved}
sections:
  _preamble: {state: draft, digest: sha256:88fc1174684396e9aef88b5804c2b8413efc7ca80c278c65504a6ce258a95378, flags: []}
  1-health-schemas-and-inputs: {state: draft, digest: sha256:cb87d9fc8b1496177a9dc1a608a9bb1059de921d386e0154b2aa5be535b02713, flags: []}
  2-health-evaluation-and-tamper-routing-alg-16: {state: draft, digest: sha256:5f205349aa2de50888fa500949291d2dbfb71bad42df59ad5573cc2f510d7b02, flags: []}
  3-touched-scope-and-rename-diff-mapper-alg-15: {state: draft, digest: sha256:e4429ad38a852a1944c049ff2801259ce50828c224f101d5f79d99334fba9a2c, flags: []}
  4-durability: {state: draft, digest: null, flags: []}
  5-matrix-and-multi-run-reduction: {state: draft, digest: null, flags: []}
  6-automatic-baseline-tightening: {state: draft, digest: null, flags: []}
  7-paired-hunk-finding-ratchet: {state: draft, digest: null, flags: []}
---
# Tenet technical specification: health indicators and ratchet

> Level L2 · Version 0.1 · Part of [tech-spec.md](../tech-spec.md) · Status: **draft, awaiting the Owner's approval** · Budget: 6,000 tokens · Split from `contracts.md`, `algorithms.md`, and `CP-0039` v6 (`L-0039`) under the rollover rule

**Context card.** Core baseline-relative code-health schemas, inputs, touched-scope diff mapping (`ALG-15`), and evaluation (`ALG-16`) for `R-175`, `R-176`, and `R-177`; CI outcomes and waiver proof in [ci.md](ci.md). Extensions (`R-178`, matrix shards, auto baseline tightening, merge atomicity, runner supervision, paired hunk enforcement) live in `CP-0060`–`CP-0065`.

## 1. Health schemas and inputs

- **Committed baseline (`kit/schemas/health-baseline.json`, `.tenet/health-baseline.json` under `protect`):** `{schema_version: 1, entries: {"<area>::<indicator>": {area, indicator, kind: "scalar" | "finding_set", origin?, tool, tool_version, config_digest, scope_digest, value?, numerator?, denominator?, allowed_counts?: Record<fp_key, int>=0}}}`. Read solely from target `<base>` (`git show <base>:.tenet/health-baseline.json`) and changed only by explicit reviewed `change-policy` commits (`origin: observed` at adoption or explicit re-baselining). Missing entry for an applicable `enforce` indicator fails `TN-HEALTH-BASELINE` at `verify`/`assure` (optional `observe`/`advise` stays `unknown`).
- **Authoritative single-report inputs (`kit/schemas/health-input.json`):** `checks.<name>.report` accepts `tenet-health-json | sarif | lcov | cobertura`; strictly one raw report per `checks.<name>` run and one authoritative check per indicator (`no matrix shard combining` — conflicting duplicates fail `TN-HEALTH-INCOMPATIBLE`). Reader bounds enforce `ci.md §3` inclusively (`<= 52,428,800` bytes = 50 MiB, root JSON/XML node at depth `1` `<= 64`, `<= 20,000` raw findings/edges/results/records before deduplication): single-report parse, schema, unknown-key or limit violations fail **`TN-REPORT-MALFORMED`**, while package/bundle-level aggregate limits fail **`TN-RECORD-BUNDLE`**.
  - **Tool identity (`tool: {name, version, config_digest}`)** comes **solely from `<base>` `tenet.yaml`'s `checks.<name>` declaration**, never from the report (`runs[].tool.driver` ignored) and never copied from baseline.
  - **`tenet-health-json` and `sarif` (the only formats eligible for `enforce`):** must supply `{coverage: {complete, analyzed_paths/modules}, scope_digest}` checked against `<base>` `inputs[]` (in SARIF `2.1.0`, `runs.length >= 1` and every `runs[i].properties` MUST supply `{coverage: {complete, analyzed_paths/modules}, scope_digest}` + optional `invocations[].executionSuccessful`; missing property -> `TN-REPORT-MALFORMED`, mismatched/cross-run `scope_digest` or `inputs[]` drift -> `TN-HEALTH-CONFIG-CHANGED`, any run `complete: false` or failed invocation -> overall `complete: false` failing `TN-GATE-UNKNOWN` in `enforce` else `unknown`; when all runs are complete with equal `scope_digest`, union `analyzed_paths/modules` and aggregate/deduplicate all `runs[].results[]` sorted canonically). Any report supplying `thresholds`/`tolerance`/`max_new`/`mode`/`waived` or forbidden keys fails `TN-REPORT-MALFORMED`.
  - **Architecture graph contract (`architecture_graph`):** allows only `{modules: [id], edges: [{from_module, to_module}], module_map_digest?: "sha256:..."}` (`reported_module_map` or inline path/area definitions are forbidden -> `TN-REPORT-MALFORMED`); a schema-valid mismatching `module_map_digest !== sha256(RFC 8785 health.architecture.modules)` fails **`TN-HEALTH-PROVENANCE`**.
  - **Raw `lcov` and `cobertura` (`metric_cap = "advise"` — advisory only, 0 gate credit):** normalize identically into `area` scalar trends (`numerator`/`denominator`), populating `tool` from `<base>` `tenet.yaml` and naming missing report metadata explicitly (`missing_metadata: ["coverage.complete", "scope_digest", ...]`), never failing `TN-REPORT-MALFORMED` for missing Tenet fields, subject to `ci.md §5:185`'s honest limit until `CP-0064`.

A subject report's `coverage.complete` is self-declared until an admitted `runner_receipt` independently binds the run, attempt, check, tested and base commits, executable, config and raw report bytes. Protected receipts enumerate the expected and actually analyzed files and required per-module units. Missing, partial, stale, duplicate-conflict or swapped receipts yield `coverage_unverified`; optional health remains advisory/unknown, and applicable enforce-required checks fail through CI §10.

## 2. Health evaluation and tamper routing (ALG-16)

1. **Precedence, applicability & check requiredness (`R-202`, `R-204`, `ALG-07`):**
   - `effective_mode(I) = min(rule_mode("health-ratchet"), I.mode ?? "observe", metric_cap(I))`, where new PR indicators default `observe` below `verify` and refuse `TN-POLICY-RULE-DECISION` at `verify`. Child `ALG-06` layers never narrow `scope_globs` or add `exclude_globs` (`TN-POLICY-LOOSEN`).
   - `metric_cap(I) = "advise"` for scalars with `population: "touched" | "sampled_runs"`, **all** `finding_set` indicators with `scope: "touched_lines"`, and raw `lcov` / `cobertura` reports.
   - Resolve applicability first on pinned `<base>` facts via `ALG-15` (touched paths or declared area dependencies per `R-202`): genuinely unknown applicability remains visible (`TN-GATE-UNKNOWN`); inapplicable indicators resolve `not-applicable`.
   - `checks.<name>` is mandatory (`verify` fails missing/malformed/`exit !== 0`) iff in `lane_checks` OR consumed by an **applicable** indicator `I` with `effective_mode(I) === "enforce"`.
2. **Comparison math (`R-175`, `R-176`):**
   - **`area_source_digest`:** Hash `sha256(RFC 8785 {source, area, patterns})` from the pinned area's own definition. For `source: "tenet.yaml"`, use the area's `paths` in written order. For `source: "codeowners"`, use the patterns of the lines assigning to that area, in file order. The digest excludes owners, decision rights, and `wip`. The `area_paths` input already reflects last-match-wins behavior.
   - **`scalar` (`population: "area"` only `enforce`-eligible):** `scope_digest = sha256(RFC 8785 {kind: "scalar", area, area_paths, area_source_digest, scope_globs, exclude_globs, unit})`. Compare via exact `BigInt` cross-multiplied rationals against `tolerance: {kind: "absolute" | "relative-pct", value >= 0}`; `relative-pct` at `baseline === 0` gives `0` slack; `denominator === 0` returns `not-applicable` iff `expected_paths` empty, else `TN-GATE-UNKNOWN`.
   - **`finding_set` (`touched_files` and `area` `enforce`-eligible; `touched_lines` capped `advise`):** `fp_key = sha256(RFC 8785 {rule_id, file, symbol: symbol ?? "", snippet_hash})` after `CRLF->LF` and collapsed horizontal whitespace; deduplicate exact location `{rule_id, file, line, end_line, symbol, snippet_hash}` to `1`. `scope_digest = sha256(RFC 8785 {kind: "finding_set", area, area_paths, area_source_digest, scope, scope_globs, exclude_globs, rule_scope, check})`. Check exact non-masking regression predicate against `policy.max_new` pinned in `<base>` `tenet.yaml` (count-based `max(0, current_ref[k] - allowed_counts[k])` for `referenced_paths[]`, no cross-area `-M50%` credit, no 20-line bypass, `"baseline stale"` advisory if counts dropped):
     $$\text{excess\_total} = \sum_{k \in \text{in\_scope}} \max(0,\; \text{current}[k] - \text{allowance}[k]) \le \text{policy.max\_new}$$
   - **`R-176` architecture (`rule_scope: "architecture"`):** `<base>` owns `health.architecture.modules: {<id>: {paths, area?}}` (`TN-HEALTH-PROVENANCE` on mismatch). Evaluates the single admitted report's sorted `architecture_graph: {modules, edges}` within `ci.md §5:185`'s honest limit, refusing `TN-GATE-UNKNOWN` on observable omissions only (`coverage.complete === false`, missing expected `<base>` module, or unknown edge endpoint; silent omission moves to `CP-0064`). Tarjan SCC runs in $O(\lvert V \rvert + \lvert E \rvert)$, emitting `{kind: "cyclic_edge", rule_id: "r176-cycle", from_module, to_module}` for edges inside non-trivial SCCs (`|SCC| > 1` or `u === v`) with at most 1 shortest lexicographic BFS cycle witness per SCC in `hint`.
3. **Waivers, 3-way `R-103` tamper, owners & `R-177` counters:**
   - **`accept-health-regression` (`R-203`):** Kernel `Decision` (`kind: "waive"`, `evaluation_id`, non-empty `reason`, `expiry` default `30d <= waiver_max_days`, `forge-verified` at `assure` with `person-present` optional, `1-of-N` typed `owners[].forge_accounts`, `0` verified-change credit). Rejects wrong-area (`TN-DEC-ACTOR`), expired (`TN-WAIVER-EXPIRED` at `now >= expiry`), and at `verify`/`assure` rejects author/diff-committer/`bots[]`/agent self-waive (`TN-GATE-SELF-WAIVE`); below `verify` (`observe`/`protect`), an owner self-waive is permitted labelled `self-waived`. A valid waiver binding another `evaluation_id` grants zero gate credit, stays an observation diagnostic (`TN-DEC-STALE`), and leaves the claim `status: "regressed"` (`TN-HEALTH-REGRESSED`, gate `"refuse"` / `"blocks"`).
- **Proof-card rendering & overflow (`contracts.md §5`, `ci.md §3`):** Omit the `Health:` line and all health sections completely when `health` is unconfigured. When configured, render `Health: <H> holding · <I> improved · <R> regressed · <W> waived · <U> unknown · <S> n/a` and ordered sections (`blocking_regressed` and `! Tamper watch:` essential/never cut; shed reverse order `holding` -> `improved` -> `advisory_regressed` -> `waived` -> `stale`/`config_changed`/`unknown`). Enforce `60,000` characters inclusive per head (or `Math.max(0, Math.floor((60_000 - overhead) / N))` across sorted PRs `#<n>\n` sharing a head, worst conclusion winning). On essential overflow, write full card bytes to `refs/tenet/records` at `proof/<work>/<evaluation_id>/<run_id>-<attempt>-card.md` (`overflow_ref`), keep `error.essential.slice(0, Math.max(0, budget - pointer.length))` + `"\n… (truncated at 60,000 characters · full proof card in refs/tenet/records)"`, and preserve the evaluated CI `conclusion`.
   - **3-way `R-103` tamper check:** `.tenet/health-baseline.json`, `tenet.yaml`, workflows, `CODEOWNERS`, **`.gitattributes`**, and `protect` `inputs[]` route to `protected-surfaces`; `ALG-09` weakening and suppressions matching `checks.<name>.suppression_patterns` route to `tests-not-weakened` / `health-tamper`; unattributed markers and mechanics emit `! Tamper watch:`.
   - **Owners & rolling `R-177` budget:** Closed owner IDs `sortAscii(unique(indicator.owner ? [indicator.owner] : check.owner ? [check.owner] : areas[area].owners))` (`TN-GATE-UNKNOWN` if empty/unmapped). Track rolling-30d counters deduplicated by `(work_id, indicator, fp_key)` / adjudicated `work_id` (`not_useful > 10%`, `waived`, `overrides`, `false_blocks > 2/100`) with `minimum_sample` (`20` changes / `10` findings).
   - **Dogfooding (outside `DEC-38` freeze, info-only):** Node `--experimental-test-coverage` LCOV (TypeScript source maps enabled), Biome complexity, and suite duration seed initial `.tenet/health-baseline.json` (`origin: observed`).

## 3. Touched-scope and rename diff mapper (ALG-15)

`src/core/diff-mapper.ts`, re-exported from `src/specs/diff-mapper.ts` (replacing private diff parsers in `src/specs/touched.ts` and `src/reports/weakening.ts` for `ALG-08`, `ALG-09`, `ALG-14`, `CP-0036`, `CP-0039`).
- **Inputs:** `(base_sha, tested_sha)`; computes `diff_base_sha = git merge-base base_sha tested_sha` and diffs `diff_base_sha..tested_sha`.
- **Attribute and environment isolation:** invoke `git` with `GIT_CONFIG_NOSYSTEM=1`, empty global config, `GIT_ATTR_NOSYSTEM=1`, `-c core.quotepath=false -c core.attributesfile= -c diff.algorithm=myers -c diff.renames=true -c diff.renameLimit=1000 -c diff.mnemonicPrefix=false -c diff.noprefix=false -c diff.relative=false diff --no-ext-diff --no-textconv --no-color --text -M50%`. Overflowing `renameLimit` fails as `unknown`.
- **Binary detection:** inspect raw blob bytes via `git cat-file --batch`; blobs containing `0x00` are `is_binary: true`, while all non-NUL blobs produce UTF-8 hunks regardless of `.gitattributes` `binary` or `-diff`.
- **Scopes (`no 20-line bypass`):** `min_changed_lines` never skips `enforce` checks (`low_sample: true` advisory badge below `20`). `touched_files` and `area` (`enforce`-eligible) compare baseline-relative multiset counts within `(file_or_renamed_path, area, fp_key)` (`-M50%` credit only within equal `area`s, and count-based `max(0, current_ref[k] - allowed_counts[k])` on `referenced_paths[]`). `touched_lines` (always capped strictly at `advise` in core `CP-0039`) checks findings overlapping `[newStart, newEnd]` added/modified hunks plus `referenced_paths[]`, never triggering on unmodified shifted lines outside `-U0` hunks.

Fixtures: `.gitattributes -diff` + deleted-test red-team case across Windows/macOS/Linux; hostile global gitconfig; `renameLimit` overflow; CRLF parity; cross-area rename.

## 4. Durability

> **Needs Owner approval for CP-0060.**

1. **Q1 (proposed).** Cache `.tenet/durability-state.json` as `{schema_version: 1, processed_head, as_of, commits, open_lines, outcomes, gaps}`. `commits[sha]` is `{integrated_at, time_source, work_id, agent_definition, work_type, attribution_revision, added_lines}`. Time source is `receipt` or `git`. Attribution and unknown counts are nullable. `added_lines` counts distinct `(origin_commit, origin_path, origin_line)` at first-parent introduction, including still-open lines, once. `open_lines[path][]` is `{line, origin_commit, origin_path, origin_line, integrated_at}`. `outcomes[]` is `{origin_commit, origin_path, origin_line, changed_in, kind}` with kind `rewritten` or `reverted`. `gaps[]` is `{from_commit, to_commit, path, reason, uncertain_lines}` with nullable path and count. `tenet board --durability [--json]` reports `{as_of, processed_head, status, complete, cohorts, gaps}`. Cohorts carry `{agent_definition, work_type, eligible_lines, rewritten_lines, reverted_lines, uncertain_lines}`. Sum deduplicated per-commit counts for eligibility. Unknown totals are null. Status is `incomplete` for missing spans or unresolved attribution, else `uncertain` for other gaps, else `holding`, including a complete empty cohort. Only `holding` has `complete: true`. View exit is 0.

2. **Q2 (proposed).** An accepted `work.integrated` naming the integration commit replaces its Git committer time. Update the commit and matching open-line times. Recompute origin selection and outcome ages on both sides at fixed `as_of`. Keep origin IDs and first-parent order. Record ambiguous bindings as gaps.

3. **Q3 (proposed).** Bind CP-0037 revisions to origin commit and work. An accepted revision that explicitly supersedes the prior head wins in either direction. Deduplicate retries. Competing heads produce an `attribution-conflict` gap. Count known affected origins as uncertain in the unknown-attribution cohort until an accepted revision resolves all heads.

4. **Q4 (proposed).** A touched text path is oversize when either blob exceeds 20,000 logical lines. A terminal newline adds no line. Record an `oversize-path` gap for the step and path. Count known affected origins once. If any affected origins cannot be enumerated, use `uncertain_lines: null`, including for missing spans or binary lineage.

5. **Q5 (proposed).** Carry origins across ALG-15 renames, including across areas. Map untouched lines from old to new paths with hunk offsets and keep the original origin tuple. Replaced old lines record their first outcome and inserted lines start new origins. Mark the first outcome `reverted` only if exactly one `This reverts commit <full-sha>.` line names the origin and inverse hunks confirm it. Other changes or removals are `rewritten`. A rename alone adds no outcome.

6. **Q6 (proposed).** For equal head, `as_of` and accepted evidence, full and incremental RFC 8785 `{cohorts, gaps}` bytes match. Sort cohorts by agent then work type, null first, and gaps by first-parent step, path and reason. UTC elapsed windows include both endpoints: origins `[as_of - 60d, as_of - 30d]`, outcomes `[origin_time, origin_time + 30d]`. Keep per-commit `added_lines`, timestamps, attribution, first outcomes and gaps through the inclusive 60-day cohort horizon. Keep per-line open lineage for 45 days. Replay before older affected origins when late evidence moves their timestamps or changes classification, and rebuild after a non-ancestor head. Disclose missing spans.

7. **Q7 (proposed).** Apply the accepted time in Q2 to both origin and outcome windows in Q6, even when the receipt arrives after a boundary. The receipt arrival time does not advance `as_of`.

8. **Q8 (proposed).** Apply Q3. A late human-to-agent backfill wins only when it is accepted for the same origin and work and explicitly supersedes the prior attribution. Arrival order alone grants no authority.

9. **Q9 (proposed).** Apply Q5. Use the ALG-15 rename mapping and hunk offsets for surviving lines. Pair no rewritten old line with a newly inserted line solely because positions coincide.

10. **Q10 (proposed).** Page first-parent history in batches of up to 250 commits. When an input supplies one page and declares more commits than it covers, or a later required page lacks lineage, record a `lineage-unavailable` gap with the count of affected origins. Use null if the count cannot be determined. A complete multi-page walk has no pagination gap.

## 5. Matrix and multi-run reduction

> **Needs Owner approval for CP-0061.**

The proposed [matrix rules](health-followon-reduction.md#5-matrix-and-multi-run-reduction) pin the shard and slot manifest, preserve the existing single-report path, and define one public reducer with canonical results for batch and incremental input. The independent distinct-samples case needs the Owner's decision before dispatch.

## 6. Automatic baseline tightening

> **Needs Owner approval for CP-0062.**

The proposed [tightening and recovery rules](health-followon-reduction.md#6-automatic-baseline-tightening) define per-key epochs, CAS and recovery through CP-0046 receipts. The receipt ID names the stored file and the full canonical receipt digest binds predecessors. The two proposed diagnostic registrations still need Owner approval under contracts §13.

## 7. Paired-hunk finding ratchet

> **Needs Owner approval for CP-0065.**

1. **Q1 (proposed).** `health-input.json` defines `paired_hunks`. The admitted bundle carries it and both raw reports. Rebuild and verify the map with ALG-15. Use target policy and coverage; a PR-tracked map or mutable ref grants no authority.

2. **Q2 (proposed).** `paired_hunks` is `{base_commit, tested_commit, target_commit, check, scope_digest, base_report_sha256, tested_report_sha256, hunks}`. `base_commit` is the ALG-15 merge base of target and tested commits. Apply Q7. Use target ALG-16 `touched_lines` scope digest, tool, format, config, expected coverage and allowances.

3. **Q3 (proposed).** Old-evidence admission failures use `TN-HEALTH-PROVENANCE` with RFC 8785 `detail` `{check, reason, expected_base, actual_base}`. Reasons are `missing-base-report`, `stale-base-report`, `wrong-base-report`, `base-digest-mismatch` and `incomplete-base-report`. Absent `actual_base` is null. The paired input is `refused` at admission for an absent or wrong-base report. The §2 health indicator remains `unknown` and applicable enforcement blocks through `TN-GATE-UNKNOWN`. Advisory may show tested findings without paired credit.

4. **Q4 (proposed).** Deduplicate exact ALG-16 locations. Within `(hunk, fp_key)` pair in sorted occurrence order and emit `{hunk_id, old_index, new_index}` with zero-based indexes. Cap each fingerprint’s credit across hunks by its target allowance in hunk order. Each in-scope new occurrence without credit contributes one to excess against `max_new`. Old occurrences outside the old hunk earn no credit.

5. **Q5 (proposed).** A hunk is `{hunk_id, old_path, new_path, old_start, old_end, new_start, new_end, old, new}`. ALG-15 ranges are `[start, start + count)` for positive count and `[start + 1, start + 1)` for zero. Sort by old path, new path, old start, new start, old end and new end. Sort path UTF-8 bytes with null first. IDs are zero-based. Occurrences are `{rule_id, fp_key, line, end_line, symbol, snippet_hash}` with inclusive lines and nullable `symbol`. Sort by line, end line, rule, symbol and snippet hash. Assign spans to their first overlapping hunk. Apply Q8 to renames. Ignore verified shift-only lines and deletions without a tested occurrence.

6. **Q6 (proposed).** Exception to §§2–3, needs Owner approval. Target-pinned `paired_hunks: true` lifts the finding cap for one complete authoritative report and single run per side. Unsupported matrix, multiple slots or required but unobserved protected supervision gives `unknown`, no credit and `TN-GATE-UNKNOWN` when applicable to enforcement. Report `TN-HEALTH-INCOMPATIBLE` for matrix or multiple slots. Unopted indicators stay advisory.

7. **Q7 (proposed).** Hash exact raw bytes for each report, binding each digest to its own commit, the same check and approved scope. A mismatching or unverifiable tested digest reports `unknown` and `TN-HEALTH-PROVENANCE` with reason `tested-digest-mismatch` or `tested-digest-unverifiable`, respectively. Neither earns paired credit.

8. **Q8 (proposed).** For a same-area ALG-15 rename, verify the old and new path coordinates, hash old locations with the new path and use the maximum of the two pathname allowances. Match only within the corresponding hunk. A cross-area rename earns no old credit.

9. **Q9 (proposed).** If the submitted map claims a tested occurrence in pairing scope but the admitted report and ALG-15 cannot place it in a canonical new hunk, report `unknown` and `TN-HEALTH-PROVENANCE` with reason `wrong-hunk-scope`, with no credit. A verified unchanged shift outside both hunks is ignored as in Q5.
