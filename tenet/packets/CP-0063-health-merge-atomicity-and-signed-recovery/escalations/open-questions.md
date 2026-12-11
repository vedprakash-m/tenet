# CP-0063 open questions

These questions block a complete implementation contract. The build contract in `tenet/specs/plan/0.1.x.md` names each question where its text is provisional. This file does not change protected kernel or CI specifications.

## OQ-63-1 · What authority can stop a merge atomically?

**Options**

1. Stop. Do not make an unattended merge decision until a protected synchronous admission hook is available.
2. A protected `tenet merge` or host pre-merge hook re-runs the full transition at the merge instant and supplies `enforced*` authority.
3. Keep the asynchronous `workflow_run`/`push`/schedule observation, label it `detected`, and require the human merge path to refresh.

**Recommendation**

Use option 2 for enforced merge authority. If the synchronous hook or its protected refresh is unavailable, use option 3: withhold auto-merge, show the stale reason, and never label the asynchronous observation `enforced*`. This avoids claiming a guarantee the existing forge timing cannot provide.

**Contract dependency**

The host integration and conclusion in `evaluateMergeTransition` cannot be finalized until this is approved.

## OQ-63-2 · What are the integration and recovery records?

**Options**

1. Treat the current CP-0046 signed receipt as the integration record and derive an inventory from all evidence receipts at replay time.
2. Add one signed `work.integrated` receipt per default-branch commit to CP-0046's existing `refs/tenet/evidence/<subject-digest>/<id>.json` store, plus an indexed inventory at `refs/tenet/records:health/integrations/<commit>.json`.
3. Add a new dedicated event or evidence store.

**Recommendation**

Use option 2. Bind the receipt through CP-0046 `signReceipt` and `verifyReceipt`; use the records ref only for the compact indexed inventory, not for a second signed store. The proposed inventory entry is:

```json
{
  "schema_version": 1,
  "integration_commit": "<commit>",
  "prev_integration_commit": "<commit-or-null>",
  "seq": 1,
  "evaluation_id": "<evaluation>",
  "waiver_decision_ids": [],
  "evidence_store_path": "refs/tenet/evidence/<subject-digest>/<id>.json"
}
```

This signed-recovery placement follows [the proposed CP-0062 rules in health-followon-reduction §6 Q1](../../../specs/tech-spec/health-followon-reduction.md#6-automatic-baseline-tightening), pending the Owner: existing records and signed evidence stores, with predecessor linkage and verified canonical bytes. Do not choose it as settled here.

### Proposed protected-text addition to kernel.md

If the Owner approves option 2, replace the missing `work.integrated` authority with this exact addition:

> `work.integrated` is emitted once for an observed default-branch commit. It carries `repository`, `integration_commit`, `base_commit`, `prev_integration_commit`, `seq`, `recorded_at`, `work_ids[]`, `evaluation_id`, `waiver_decision_ids[]`, and `evidence_store_path`. `integration_commit` is the subject anchor. A duplicate with the same immutable tuple is idempotent; a different tuple at the same commit is a conflict. Replay holds missing or conflicting integration authority and never infers no-waiver status from the absence of a receipt.

## OQ-63-3 · What happens to missing, late, duplicate or corrupt integration and recovery receipts?

**Options**

1. A bounded grace period then `unknown`; corrupt or conflicting entries fail.
2. Immediate `unknown` and R-143 decline on every gap.
3. Reconstruct from Git and retain a visible `detected` fallback.

**Recommendation**

Use option 1. Keep late delivery replayable during a documented bounded horizon, then hold new express/quick admission with R-143 `declined`. Corrupt, duplicate-with-different-bytes, or conflicting predecessor entries fail immediately. Git is context, never authority that a waiver did not exist.

The horizon needs the Owner's approval; the packet suggests a commit-anchored sequence but does not fix the maximum delay.

## OQ-63-4 · How is R-143 area readiness aggregated across pull requests?

**Options**

1. Any active declined or regressed integration makes the area unavailable for new express/quick work until an explicit recovery.
2. Use the latest integration only.
3. Count exceptions per pull request and allow a threshold.

**Recommendation**

Use option 1. R-143 is area readiness, not per-pull-request health. A later clean result does not silently erase an unrelated active exception. Existing in-flight work keeps its lane until the next gate, as R-143 states.

## OQ-63-5 · How are target-basis and expiry races represented?

**Options**

1. Refresh once, then merge without recheck.
2. Return `re-evaluate` when target policy, floor, candidate or waiver expiry changed between check and merge.
3. Return `failure` for every race.

**Recommendation**

Use option 2. The result remains explicit and retryable, with `basis_changed`, `waiver_expired`, or `candidate_superseded` findings. Missing authority to re-read the current basis is a protected-control failure at `verify`, not a stale success.

## OQ-63-6 · How are signed orphan and predecessor conflicts recovered?

**Options**

1. Stop on ambiguity. Require a unique verified predecessor chain, preserve the active state, and resolve multiple eligible children by an approved `change-policy`.
2. Choose the newest signature, lexicographically first receipt, or another deterministic ordering.
3. Reconstruct the active state from unsigned Git history when the signed chain is missing.

**Recommendation**

Use option 1. This follows [health-followon-reduction §6 Q3/Q7/Q8](../../../specs/tech-spec/health-followon-reduction.md#6-automatic-baseline-tightening), pending the Owner, and it preserves the signed evidence guarantee: no tie-break silently confers authority on one competing receipt. Missing predecessor or invalid signature stays provenance failure; a missing chain never falls back to unsigned Git state.
