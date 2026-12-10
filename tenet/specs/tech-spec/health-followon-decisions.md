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

> **Needs Owner approval.** The [proposed health rules](health.md#4-durability) and [build contracts](../plan/0.1.x.md#build-contracts) remain drafts. Build dispatch waits for approval and resolution of incompatible independent cases.

This brief covers all 42 questions in the four `QUESTIONS.md` files merged by [#147](https://github.com/vedprakash-m/tenet/pull/147). Fixture impact was checked against main `1dabd551965245a30ea849c6a60ab0353c2df483`. Each question identifies the numbered rule that contains the exact proposed text. Fixture changes listed below belong to the independent author.


## CP-0060. Durability

Exact proposed text in [health §4](health.md#4-durability). No new diagnostics.

### 1. What exact `durability-state.json` fields and unit of `uncertain_lines` are normative?

Use §4 Q1. The alternative is to use day totals or fail the view. Retain origin identities and expose the exact gap status with counts.

### 2. If `work.integrated` arrives late, does it replace the fallback Git committer time for the 30-day cutoff, and for which lineage fields?

Use §4 Q2. The alternative is to pin the first timestamp or sort by receipt time. Replace fallback time for both counts while keeping Git order.

### 3. How are delayed human-to-agent and agent-to-human attribution backfills resolved when one origin commit has conflicting records?

Use §4 Q3. The alternative is to prefer the newest receipt or one attribution class. Use explicit, accepted supersession.

### 4. Is a 20,001-line changed path the exact oversize threshold, or should the threshold remain unbounded until the implementation defines it?

Use §4 Q4. The alternative is to leave the limit unbounded or use bytes. Use the packet’s line limit and report unenumerable counts.

### 5. Does a rename plus rewrite count as one rewrite or as both rename and rewrite for the durability cohort?

Use §4 Q5. The alternative is to count a rename as churn or count every rewrite. Count the first content outcome and carry surviving origins.

### 6. Must full and incremental reducers emit byte-identical cohorts, and when must the 30-day and 60-day windows move relative to a late receipt?

Use §4 Q6. The alternative is to keep every open line for 60 days or replay each query. Keep compact introduction counts for the full cohort and replay only affected older lineage.

### 7. When delayed `work.integrated` arrives, does it replace fallback Git committer time for all history windows?

Use §4 Q7. The alternative is to move the clock with the receipt. Use the corrected timestamp at the same `as_of`.

### 8. Which origin record wins during a delayed human-to-agent attribution backfill?

Use §4 Q8. The alternative is to accept the latest arrival without a binding. Require origin/work match and explicit supersession.

### 9. How are rename-plus-rewrite lines paired across old and new paths?

Use §4 Q9. The alternative is to pair changed lines by equal positions. Use the rename and hunk mapping for unchanged lines only.

### 10. How is a line from a run with more than 250 commits marked when lineage precision is not available?

Use §4 Q10. The alternative is to treat any history over 250 commits as lost. Use available pages and report only an actual lineage gap.

**Independent cases on main**

- changes independent case `n01-incomplete-span`. Make the missing span explicit so the fixture distinguishes unresolved history from a valid unattributed origin.
- changes independent case `n02-oversize-touched-path`. Supply the old/new blob line counts or an adapter mapping for the oversize evidence and the 20,001 known affected origins.
- changes independent case `p04-delayed-integration`. Provide an accepted commit-bound integration receipt. Replace the placeholder with `holding`, one cohort and zero uncertain lines.
- changes independent case `p05-delayed-human-agent-backfill`. Supply accepted, explicit supersession. Expect the builder cohort and remove the unresolved Q8 placeholder.
- changes independent case `p07-over250-commits`. Keep `uncertain` for the one supplied page with declared missing lineage. Make that partial page explicit. A complete multi-page traversal is `holding`.
- changes independent case `p10-incremental-equals-full`. Expand the equality case to an open eligible origin aged 46–60 days and assert its nonzero `eligible_lines` in both modes.
- All current durability cases use a compact fixture verdict with counts. Map the new public `status`, cohorts and gaps to those assertions in the independent harness. Each of the existing holding cases keeps its result.

## CP-0061. Matrix and multi-run reduction

Exact proposed text in [health §5](health-followon-reduction.md#5-matrix-and-multi-run-reduction). Reuse the routed codes in Q2 and Q3. Q2 specifies an admission diagnostic and a separate gate code.

### 1. Which exact fields are required in `checks.<name>.matrix.shards[]`: `job`, `index`, `scope_globs`, and `required`?

Use §5 Q1. The alternative is to infer the shard set from arrivals. Require the target manifest and safe defaults.

### 2. What exact diagnostic names and JSON shapes must distinguish missing, unknown, swapped-scope, overlapping-selector, and conflicting-payload failures?

Use §5 Q2. The alternative is to invent a diagnostic per shard failure. Reuse the admission code families and separate the gate refusal.

### 3. How are non-additive scalar kinds handled in `matrix-distinct`: refuse them, use a declared reducer, or mark them unknown?

Use §5 Q3. The alternative is to average scores or allow arbitrary reducers. Keep non-additive results unknown, without admission.

### 4. When one shard reports SARIF and another reports a native health report, can they compose, or must every shard use the same format?

Use §5 Q4. The alternative is to mix formats after normalization. Require one declared format per slot.

### 5. What is the canonical cycle witness when one cross-shard SCC has multiple shortest cycles?

Use §5 Q5. The alternative is to change the single-report witness or use Tarjan’s iteration order. Apply canonical shortest-cycle selection only to matrix composition.

### 6. Does incremental reduction expose a separate public entry point and result shape, or must it reuse the full-reduction view?

Use §5 Q6. The alternative is to expose a second incremental API. Reuse the full entry point and result.

### 7. Is shard arrival order part of the public result, or does the public view expose only sorted canonical findings? This is unresolved by p08.

Use §5 Q7. The alternative is to expose shard arrival order. Expose canonical output only.

### 8. How are repeated `sampled_runs` samples concatenated and deduplicated?

Use §5 Q8. The alternative is to deduplicate by sample value or allow overlapping distinct selectors. Deduplicate repeat deliveries by position and keep the agree-only exception pending the conflict decision.

### 9. How are secondary `health_reports[]` slots ordered and matched across shards?

Use §5 Q9. The alternative is to use arrival position as slot identity. Use pinned, ASCII-sorted slot IDs.

### 10. How are SARIF `runs[]` aggregated with matrix-distinct selectors?

Use §5 Q10. The alternative is to read only the first SARIF run or combine metadata loosely. Admit all runs against the pinned subject before union.

### 11. What result is required for overlapping scope selectors?

Use §5 Q11. The alternative is to allow equal selectors in distinct mode. Refuse any overlap of the resolved distinct populations.

### 12. What exact rule decides that a scalar is non-additive and cannot be sum-reduced?

Use §5 Q12. The alternative is to infer additivity from a numeric value. Require explicit integer components with shared semantics.

**Independent cases on main**

- changes independent case `n07-nonadditive-scalar`. Keep `unknown`. Expect reason `non-additive-scalar` with `TN-HEALTH-INCOMPATIBLE`, no normalized value or gate credit.
- changes independent case `p04-sampled-runs-samples`. Blocked on the Owner. The positive distinct/overlapping selector fixture conflicts with the merged packet. Do not change it until the Owner decides.
- changes independent case `p05-secondary-health-slots`. Pin and supply slot IDs in the fixture adapter or manifest, and assert canonical independent slot output.
- changes independent case `p08-shard-order-invariance`. Keep `pass` and the canonical findings, remove the resolved Q7 dependency, and exercise reversed arrival and incremental collection.
- **Owner decision for `p04`.** The merged packet’s GPT R4 F8 and MAI R4 F2 specify sample concatenation in agree and disallow overlapping distinct selectors. The independent case expects a pass for overlapping distinct selectors. Either authorize a case correction to agree, or approve an explicit new overlap rule for advisory samples. Hold this case until decided. See the [packet escalation](../../packets/CP-0061-health-matrix-and-multi-run-reduction/escalations/sampled-runs-distinct.md).

## CP-0062. Automatic baseline tightening

Exact proposed text in [health §6](health-followon-reduction.md#6-automatic-baseline-tightening). Q3 proposes `TN-HEALTH-RECOVERY-CONFLICT` and Q5 proposes `TN-HEALTH-CAS-STALE`. The [exact messages and fixes](health-followon-reduction.md#6-automatic-baseline-tightening) and both contracts §13 registrations need Owner approval. Q7 reuses `TN-HEALTH-PROVENANCE`.

### 1. What exact file and ref paths hold the monotonic baseline, signed snapshot, and predecessor chain for CAS recovery?

Use §6 Q1. The alternative is to use a digest as an implicit filename or change CP-0046. Use the shipped explicit receipt `id` path and keep full chain digests separate.

### 2. Which actor or decision authorizes a `reset_seq` bump and a change-policy reset?

Use §6 Q2. The alternative is to reset automatically on config drift or use one global epoch. Use authorized, per-key epoch changes.

### 3. When two signed orphans exist for one `main_commit`, is recovery explicitly ambiguous until an Owner decision, or does a deterministic predecessor choose the winner?

Use §6 Q3. The alternative is to select by signing time or lexical order. Keep recovery unknown until there is a unique eligible anchored chain or approved choice.

### 4. Which fields belong to `health_basis_digest` beyond limits and expiries, and is `predecessor_sha256` included in that digest?

Use §6 Q4. The alternative is to hash the complete overlay. Hash only effective limits and expiries.

### 5. What exact diagnostic codes and retry state are required for stale CAS, missing reset epoch, sibling-key expansion, and signed-orphan ambiguity?

Use §6 Q5. The alternative is to blindly retry the original payload. Recompute the eligible proposal at the current tip and epoch.

### 6. Is a same-commit retry that is policy-ineligible always holding, or can an eligible reset exception change it? This is unresolved by p10.

Use §6 Q6. The alternative is to treat a same-commit retry as privileged. Recheck eligibility and keep reset authority separate.

### 7. What exact predecessor validation rule distinguishes an invalid predecessor digest from a valid older tip? This is unresolved by p11.

Use §6 Q7. The alternative is to trust any SHA-shaped predecessor. Check syntax, receipt digest, signature and chain membership.

### 8. How is a signed predecessor chain recovered when the records tip is newer than the candidate snapshot?

Use §6 Q8. The alternative is to restore the supplied older overlay wholesale. Skip ancestors and replay only verified descendants.

### 9. Which fields are included in `health_basis_digest` beyond limits and expiries?

Use §6 Q9. The alternative is to include attempt or predecessor in the basis. Keep the semantic projection from Q4.

### 10. Which universal `canTighten` gates are mandatory before every CAS branch?

Use §6 Q10. The alternative is to exempt retries or reset races from eligibility checks. Apply the same gates before all write branches.

### 11. How does parallel `main` tightening select the final element-wise minimum without clobbering a later `change-policy` reset?

Use §6 Q11. The alternative is to take the last write to finish. Recompute at the current CAS tip and preserve newer epochs and siblings.

**Independent cases on main**

- changes independent case `n01-stale-predecessor`. Give the attempt a pinned predecessor and the retry an active anchor; a Git records tip and a snapshot digest are distinct. Assert refusal on a stale bound predecessor and test CAS exhaustion separately.
- changes independent case `n04-signed-orphan-recovery`. Keep `unknown` for unverifiable or unanchored inputs. A conflict case needs verified children of the same eligible anchor and should assert `TN-HEALTH-RECOVERY-CONFLICT` and unchanged overlay in place of the undecided reason.
- changes independent case `p04-predecessor-recovery`. Include a verified anchor and descendant link. Keep `recovered` only for a descendant advancing the current overlay; add an already-applied older ancestor as a no-write case.
- changes independent case `p05-semantic-basis-digest`. Provide canonical limits and UTC expiry instants. Replace the placeholder with the computed non-null digest and compare different run and attempt metadata.
- changes independent case `p10-ineligible-same-commit-retry`. Remove the dependency marker. Assert `unchanged` for the write operation, no evidence credit and the existing allowance.
- changes independent case `p11-invalid-predecessor`. Replace the placeholder with refusal, `TN-HEALTH-PROVENANCE` and `invalid-predecessor`. Verify that the active overlay is unchanged.

## CP-0065. Paired-hunk finding ratchet

Exact proposed text in [health §7](health.md#7-paired-hunk-finding-ratchet). Reuse `TN-HEALTH-PROVENANCE`, `TN-HEALTH-INCOMPATIBLE` and `TN-GATE-UNKNOWN`.

### 1. What exact committed source owns the old occurrence map: `health-input.json`, an evidence ref, or the health bundle?

Use §7 Q1. The alternative is to use a PR-tracked map or follow a mutable ref. Bind both raw reports and recompute the map.

### 2. Which report and scope digests bind the base occurrence map to `base_commit`, `tested_commit`, and `check`?

Use §7 Q2. The alternative is to use the target tip as old evidence regardless of merge base. Bind the old report to the ALG-15 old coordinates.

### 3. What exact diagnostic code should be used when old evidence is absent or points at a wrong base?

Use §7 Q3. The alternative is to use a new code per evidence fault or pass without old evidence. Refuse the paired input and leave the indicator unknown pending evidence.

### 4. How are one-to-one matches represented for duplicate `fp_key` values at the same or different locations?

Use §7 Q4. The alternative is to collapse duplicates by fingerprint or use nearest lines across hunks. Pair once in canonical order against the pinned allowance.

### 5. Should `old` and `new` hunk maps include exact `old_start`, `old_end`, `new_start`, `new_end`, `symbol`, and `snippet_hash`, or is the stub's narrower set sufficient?

Use §7 Q5. The alternative is to trust report-supplied hunk IDs and positions. Rebuild the canonical hunk and occurrence identities.

### 6. Before CP-0061/CP-0064 exist, how should paired hunk evidence reject matrix or protected-supervision uncertainty rather than pass it?

Use §7 Q6. The alternative is to accept partial multi-run data or delay all pairing. Enable complete single-report pairing only when the stated controls are available.

### 7. Which report digest binds a base/head hunk occurrence map to the checked report?

Use §7 Q7. The alternative is to use a bundle label or the caller’s claimed digest. Hash the raw base and tested bytes separately.

### 8. How are renamed old/new paths matched when one fingerprint occurs in both hunks?

Use §7 Q8. The alternative is to carry credit across all renames. Carry eligible same-area credit using the verified old/new pair.

### 9. Does wrong hunk scope produce refusal or unknown, and under what evidence?

Use §7 Q9. The alternative is to treat out-of-hunk evidence as clean or as a normal excess. Make a false pairing-scope claim unknown and distinguish a verified unchanged shift.

**Independent cases on main**

- changes independent case `p06-absent-matrix-supervision`. Keep `unknown` and remove the Q6 dependency. Make the applicable supervision requirement explicit; the absence of CP-0064 alone does not bar an otherwise eligible single-report input.
- changes independent case `p07-wrong-hunk-scope`. Keep `unknown`. Supply a claimed in-scope pairing and an ALG-15 hunk that misses it, then require `wrong-hunk-scope`; keep the verified shift-only case separately.
- changes independent case `p09-stale-report-digest`. Keep `unknown`. Supply actual tested report bytes and a digest that differs for `tested-digest-mismatch`; with absent bytes assert `tested-digest-unverifiable` instead. Remove the dependency marker once the fixture distinguishes them.
- Cases `n02-wrong-base-evidence` and `n03-absent-base-evidence` keep their admission-level `refused` result under Q3. The health indicator’s evaluation-level status remains `unknown` under §2.
