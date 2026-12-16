# CP-0039 Escalation: Independent Health Case Updates (`#153` Reconciliation)

**Status:** Needs Owner approval before any edit to `pkg/conformance/` (per `AGENTS.md` and `tenet/packets/CP-0039-health-indicators-and-ratchet/preflight.md`).  
**Scope:** Eight independent conformance cases across `CP-0061`, `CP-0062`, and `CP-0065` currently marked `todo` in `test/health/cp-0061/conformance.test.ts`, `test/health/cp-0062/conformance.test.ts`, and `test/health/cp-0065/conformance.test.ts` because their `pkg/conformance/health-cp-006*/` expectations reflect open Owner questions or unresolved placeholders rather than the answers merged in PR [#153](https://github.com/vedprakash-m/tenet/pull/153) (`tenet/specs/tech-spec/health-followon-decisions.md`, `health-followon-reduction.md`, and `health.md`).

---

## Summary Table

| Case | Current Expectation | Merged `#153` Answer | Implied Case Update | Recommendation |
|---|---|---|---|---|
| `CP-0061 n07-nonadditive-scalar` | `status: "unknown"`, `"non-additive scalar requires owner decision"` | §5 Q3 & Q12 (`TN-HEALTH-INCOMPATIBLE`, reason `non-additive-scalar`) | Keep `unknown` at evaluation; expect `code: "TN-HEALTH-INCOMPATIBLE"`, `reason: "non-additive-scalar"`, no normalized value or gate credit | **Approve & request author update** |
| `CP-0061 p08-shard-order-invariance` | `status: "pass"`, `value: ["K1","K2"]`, `arrival_order_invariant: true`, `depends_on: "CP-0061 Q7"` | §5 Q7 (canonical ASCII ordering; arrival order not public) | Remove `depends_on`; keep `pass` / canonical values; also check `incremental_equals_full: true` | **Approve & request author update** |
| `CP-0062 n04-signed-orphan-recovery` | `status: "unknown"`, `"signed orphan recovery is undecided"` | §6 Q3 & Q7 (`unknown` + `TN-HEALTH-PROVENANCE` for unanchored/missing predecessor; `TN-HEALTH-RECOVERY-CONFLICT` for >=2 verified children of one eligible anchor) | Replace `"signed orphan recovery is undecided"` with `"missing-predecessor"` + `TN-HEALTH-PROVENANCE` (or split/supply shared anchor for `TN-HEALTH-RECOVERY-CONFLICT`) | **Approve `TN-HEALTH-RECOVERY-CONFLICT` in `contracts.md §13` & split/update `n04`** |
| `CP-0062 p05-semantic-basis-digest` | `status: "unknown"`, `basis_digest: null`, `depends_on: "CP-0062 Q7"`, `"stable semantic digest is not settled"` | §6 Q4 & Q9 (RFC 8785 `{limits, expiries}` excludes epochs, predecessor, and run/attempt fields) | Supply UTC ISO-8601 `expiries` + varied `mutable_run_attempt` in `input.json`; expect `status: "holding"`, non-null `basis_digest`, `mutable_metadata_excluded: true`; drop `depends_on`/`reason` | **Approve & request author update** |
| `CP-0062 p10-ineligible-same-commit-retry` | `status: "unknown"`, `payments: {"K1":3}`, `depends_on: "CP-0062 Q6"`, `"same-commit retry eligibility is undecided"` | §6 Q6 & Q10 (universal `canTighten` gates run before all branches; ineligible retry writes nothing) | Remove `depends_on`; assert write `unchanged` / `holding`, no evidence credit, and `payments: {"K1":3}` | **Approve & request author update** |
| `CP-0062 p11-invalid-predecessor` | `status: "unknown"`, `depends_on: "CP-0062 Q7"`, `"invalid predecessor result is undecided"` | §6 Q7 (non-null predecessor failing `^sha256:[0-9a-f]{64}$` refused with `TN-HEALTH-PROVENANCE` / `invalid-predecessor`) | Remove `depends_on`; expect refusal (`status: "refused"`), `code: "TN-HEALTH-PROVENANCE"`, `reason: "invalid-predecessor"`, unchanged overlay | **Approve & request author update** |
| `CP-0065 p06-absent-matrix-supervision` | `status: "unknown"`, `"paired hunk requires matrix supervision before enforce"`, `depends_on: "CP-0065 Q6"` | §7 Q6 (single-report `paired_hunks: true` works when supervision not required; required-unproved returns `unknown` + `TN-GATE-UNKNOWN`) | Make required supervision explicit in `input.json`; remove `depends_on` from `expected.json` (and expect `TN-GATE-UNKNOWN` / `unproved-supervision`) | **Approve §7 Q6 (confirming preflight D3 boundary) & request author update** |
| `CP-0065 p09-stale-report-digest` | `status: "unknown"`, `"tested report digest is stale for the tested subject"`, `depends_on: "CP-0065 Q7"` | §7 Q7 (hash raw bytes separately; mismatch -> `tested-digest-mismatch`, absent bytes -> `tested-digest-unverifiable`, both `TN-HEALTH-PROVENANCE`) | Supply `tested_report_bytes` differing from `tested_report_digest` in `input.json` (plus separate unverifiable check); expect `TN-HEALTH-PROVENANCE` / `tested-digest-mismatch` and remove `depends_on` | **Approve & request author update** |

---

## Case-by-Case Analysis

### 1. `CP-0061 n07-nonadditive-scalar`
- **Path:** `pkg/conformance/health-cp-0061/n07-nonadditive-scalar/{input.json,expected.json}`
- **Current expectation:**
  `{"status":"unknown","reason":"non-additive scalar requires owner decision"}` against two `matrix-distinct` scalar bundles (`additive: false`, `value: 0.8` and `0.9` over disjoint `src/a/**` and `src/b/**`).
- **Answer merged in `#153`:**
  - `health-followon-decisions.md` CP-0061 Q3 & Q12 / `health-followon-reduction.md` §5 Q3 & Q12: A scalar is additive only when shards report explicit integer numerator/denominator components with shared unit and metric semantics over disjoint populations. Non-additive scalars (`additive: false` or bare `value` scores) refuse matrix admission with `TN-HEALTH-INCOMPATIBLE`, reason `"non-additive-scalar"`, `detail: {check, reason: "non-additive-scalar", shard_ids, slot}`, admitting no scalar and yielding evaluation `unknown` with zero gate credit.
  - `health-followon-decisions.md:125`: *"Keep `unknown`. Expect reason `non-additive-scalar` with `TN-HEALTH-INCOMPATIBLE`, no normalized value or gate credit."*
- **Exact case update implied:**
  - Update `expected.json` to expect `code: "TN-HEALTH-INCOMPATIBLE"` and `reason: "non-additive-scalar"` (and at evaluation level `status: "unknown"`, no value, no gate credit; in `test/health/cp-0061/conformance.test.ts`, either distinguish admission `refused` from evaluation `unknown` or map admission refusal to indicator `status: "unknown"` with preserved `code`/`detail.reason`).
- **Recommendation:** **Approve §5 Q3/Q12 and request the independent author update `n07/expected.json`**, replacing `"non-additive scalar requires owner decision"` with `reason: "non-additive-scalar"` and `code: "TN-HEALTH-INCOMPATIBLE"`. (Note: `src/verify/health-matrix.ts` already implements this behavior, verified by `test/health/cp-0061/conformance.test.ts:162-167`.)

---

### 2. `CP-0061 p08-shard-order-invariance`
- **Path:** `pkg/conformance/health-cp-0061/p08-shard-order-invariance/{input.json,expected.json}`
- **Current expectation:**
  `{"status":"pass","kind":"finding_set","value":["K1","K2"],"arrival_order_invariant":true,"depends_on":"CP-0061 Q7"}` against `matrix-agree` shards `b` then `a` both reporting `["K1", "K2"]`.
- **Answer merged in `#153`:**
  - `health-followon-decisions.md` CP-0061 Q7 / `health-followon-reduction.md` §5 Q7: Shard arrival order is excluded from public output; shard IDs, slot IDs, findings, and diagnostics are ASCII-sorted so full, reversed, and incremental reductions emit identical bytes.
  - `health-followon-decisions.md:128`: *"Keep `pass` and the canonical findings, remove the resolved Q7 dependency, and exercise reversed arrival and incremental collection."*
- **Exact case update implied:**
  - Remove `"depends_on": "CP-0061 Q7"` from `expected.json` and add `"incremental_equals_full": true` alongside `"arrival_order_invariant": true` while keeping `"status": "pass"`, `"kind": "finding_set"`, `"value": ["K1", "K2"]`.
- **Recommendation:** **Approve §5 Q7 and remove `"depends_on"` (plus add `incremental_equals_full: true`) in `p08/expected.json`.** (`test/health/cp-0061/conformance.test.ts:219-231` already passes rotation and reversal invariance across every CP-0061 case.)

---

### 3. `CP-0062 n04-signed-orphan-recovery`
- **Path:** `pkg/conformance/health-cp-0062/n04-signed-orphan-recovery/{input.json,expected.json}`
- **Current expectation:**
  `{"status": "unknown", "reason": "signed orphan recovery is undecided"}` against `input.json` supplying two snapshots with distinct unanchored predecessors (`"sha256:a"` and `"sha256:b"`).
- **Answer merged in `#153`:**
  - `health-followon-decisions.md` CP-0062 Q3 & Q7 / `health-followon-reduction.md` §6 Q3 & Q7 / `health-followon-decisions.md:182`:
    1. Unverifiable or unanchored snapshots (`predecessor_sha256` missing/disconnected from the floor or active anchor) remain `status: "unknown"` with `TN-HEALTH-PROVENANCE` (`missing-predecessor`).
    2. Multiple verified eligible children continuing the **same** eligible anchor refuse recovery with **`TN-HEALTH-RECOVERY-CONFLICT`** (proposed for registration under `contracts.md §13`) and keep the active overlay unchanged.
- **Exact case update implied:**
  - Because `n04/input.json` currently supplies two distinct unanchored predecessors (`sha256:a` and `sha256:b`), `recoverHealthBaseline` returns `status: "unknown"`, `code: "TN-HEALTH-PROVENANCE"`, `reason: "missing-predecessor"`.
  - Either:
    - **(A)** Keep `n04/input.json` as the unanchored-orphan case and update `n04/expected.json` to `{"status": "unknown", "code": "TN-HEALTH-PROVENANCE", "reason": "missing-predecessor"}` (adding a new conflict fixture where two verified children share the same anchor for `TN-HEALTH-RECOVERY-CONFLICT`); **or**
    - **(B)** Update `n04/input.json` so both verified snapshots continue one eligible anchor and update `n04/expected.json` to expect `TN-HEALTH-RECOVERY-CONFLICT` with unchanged overlay (keeping a separate unanchored `missing-predecessor` case).
- **Recommendation:**
  1. **Approve registration of `TN-HEALTH-RECOVERY-CONFLICT`** (and `TN-HEALTH-CAS-STALE`) under `contracts.md §13` (and update `src/verify/health-tighten.ts` so `recovery-conflict` emits `"TN-HEALTH-RECOVERY-CONFLICT"` instead of `null`).
  2. **Follow Option (B) (matching `health-followon-decisions.md:182`) or split into two explicit cases (`missing-predecessor` vs `recovery-conflict`)**, removing `"signed orphan recovery is undecided"` from `n04/expected.json`.

---

### 4. `CP-0062 p05-semantic-basis-digest`
- **Path:** `pkg/conformance/health-cp-0062/p05-semantic-basis-digest/{input.json,expected.json}`
- **Current expectation:**
  `{"status":"unknown","basis_digest":null,"depends_on":"CP-0062 Q7","reason":"stable semantic digest is not settled"}` with `input.json`: `expiries: {"waiver": 30}`, `limits: {"allowed_counts": {"K1": 2}}`, `mutable_run_attempt: {"run": "run-a", "attempt": 1}`.
- **Answer merged in `#153`:**
  - `health-followon-decisions.md` CP-0062 Q4 & Q9 / `health-followon-reduction.md` §6 Q4 & Q9: `health_basis_digest` is `"sha256:"` + SHA-256 of RFC 8785 `{limits, expiries}` mapping stable keys to reduced rational limits / positive finding allowances and UTC expiry instants; epochs (`reset_seq`), `predecessor_sha256`, commits, runs, and attempts stay outside the digest.
  - `health-followon-decisions.md:184`: *"Provide canonical limits and UTC expiry instants. Replace the placeholder with the computed non-null digest and compare different run and attempt metadata."*
- **Exact case update implied:**
  - In `p05/input.json`, replace `"expiries": {"waiver": 30}` with canonical UTC ISO-8601 instant strings (e.g. `"2026-12-31T00:00:00Z"`) and include distinct `mutable_run_attempt` inputs to compare.
  - In `p05/expected.json`, remove `depends_on` and `reason`, set `status: "holding"`, expect the computed non-null `sha256:...` `basis_digest`, and assert `mutable_metadata_excluded: true` (matching `test/health/cp-0062/conformance.test.ts:119, 221-232`).
- **Recommendation:** **Approve §6 Q4/Q9 and request the independent author update `p05/input.json` (UTC expiry instants + varied run/attempt metadata) and `p05/expected.json` (`status: "holding"`, exact non-null `basis_digest`, drop `depends_on`/`reason`).**

---

### 5. `CP-0062 p10-ineligible-same-commit-retry`
- **Path:** `pkg/conformance/health-cp-0062/p10-ineligible-same-commit-retry/{input.json,expected.json}`
- **Current expectation:**
  `{"status":"unknown","payments":{"K1":3},"reason":"same-commit retry eligibility is undecided","depends_on":"CP-0062 Q6"}` against `policy_ineligible: true`, `baseline: {"payments":{"K1":3}}`, `candidate: {"payments":{"K1":2}}`.
- **Answer merged in `#153`:**
  - `health-followon-decisions.md` CP-0062 Q6 & Q10 / `health-followon-reduction.md` §6 Q6 & Q10: All `canTighten` gates run before every write/retry branch; an ineligible same-commit retry leaves the active overlay unchanged (`status: "unchanged"`, `reason: "ineligible"`, surfaced as `holding` with zero evidence credit) and keeps `{"K1": 3}`.
  - `health-followon-decisions.md:185`: *"Remove the dependency marker. Assert `unchanged` for the write operation, no evidence credit and the existing allowance."*
- **Exact case update implied:**
  - Remove `"depends_on": "CP-0062 Q6"` from `p10/expected.json`, replace `"status": "unknown"` and `"reason": "same-commit retry eligibility is undecided"` with the settled unchanged/holding expectation (`status: "holding"` in adapter view or `write_status: "unchanged"`, `evidence_credit: 0`), and keep `payments: {"K1": 3}`.
- **Recommendation:** **Approve §6 Q6/Q10 and request the independent author remove `depends_on` and update `p10/expected.json` to expect unchanged overlay / zero credit (`payments: {"K1": 3}`).**

---

### 6. `CP-0062 p11-invalid-predecessor`
- **Path:** `pkg/conformance/health-cp-0062/p11-invalid-predecessor/{input.json,expected.json}`
- **Current expectation:**
  `{"status":"unknown","reason":"invalid predecessor result is undecided","depends_on":"CP-0062 Q7"}` against `predecessor_sha256: "not-a-digest"`, `baseline: {"payments":{"K1":3}}`, `candidate: {"payments":{"K1":2}}`.
- **Answer merged in `#153`:**
  - `health-followon-decisions.md` CP-0062 Q7 / `health-followon-reduction.md` §6 Q7: Any non-null `predecessor_sha256` failing `^sha256:[0-9a-f]{64}$` is refused with `TN-HEALTH-PROVENANCE` and `reason: "invalid-predecessor"`, leaving the active overlay untouched.
  - `health-followon-decisions.md:186`: *"Replace the placeholder with refusal, `TN-HEALTH-PROVENANCE` and `invalid-predecessor`. Verify that the active overlay is unchanged."*
- **Exact case update implied:**
  - Remove `"depends_on": "CP-0062 Q7"` from `p11/expected.json`, set `status: "refused"`, `code: "TN-HEALTH-PROVENANCE"`, `reason: "invalid-predecessor"`, and assert the active overlay remains `{"K1": 3}`.
- **Recommendation:** **Approve §6 Q7 and request the independent author update `p11/expected.json` accordingly.** (`src/verify/health-tighten.ts` already implements this exact refusal, verified by `test/health/cp-0062/conformance.test.ts:176, 279-297`.)

---

### 7. `CP-0065 p06-absent-matrix-supervision`
- **Path:** `pkg/conformance/health-cp-0065/p06-absent-matrix-supervision/{input.json,expected.json}`
- **Current expectation:**
  `{"status":"unknown","reason":"paired hunk requires matrix supervision before enforce","depends_on":"CP-0065 Q6"}` against `input.json` (`matrix_supervision: false`, single old/new occurrences).
- **Answer merged in `#153`:**
  - `health-followon-decisions.md` CP-0065 Q6 / `health.md` §7 Q6 / `preflight.md` D3: `paired_hunks: true` enables pairing for a single complete authoritative report per side (rejecting unsupported matrix or multi-slot inputs with `TN-HEALTH-INCOMPATIBLE`). When protected supervision is **required** by policy/lane rules but unproved, the outcome is `status: "unknown"`, `code: "TN-GATE-UNKNOWN"`, `detail.reason: "unproved-supervision"`, with zero paired credit. Absence of `CP-0064` alone does not bar single-report pairing when supervision is not required.
  - `health-followon-decisions.md:230`: *"Keep `unknown` and remove the Q6 dependency. Make the applicable supervision requirement explicit; the absence of CP-0064 alone does not bar an otherwise eligible single-report input."*
- **Exact case update implied:**
  - Update `p06/input.json` to make the applicable supervision requirement explicit (e.g., `"supervision_required": true` alongside `"matrix_supervision": false` rather than inferring requirement from `matrix_supervision === false` alone).
  - Remove `"depends_on": "CP-0065 Q6"` from `p06/expected.json` (and align `code: "TN-GATE-UNKNOWN"` / `detail.reason: "unproved-supervision"`).
- **Recommendation:** **Approve `health.md §7 Q6` (confirming `CP-0065`'s single-report boundary under preflight D3) and ask the independent author to make the supervision requirement explicit in `p06/input.json` and drop `depends_on` from `p06/expected.json`.**

---

### 8. `CP-0065 p09-stale-report-digest`
- **Path:** `pkg/conformance/health-cp-0065/p09-stale-report-digest/{input.json,expected.json}`
- **Current expectation:**
  `{"status":"unknown","reason":"tested report digest is stale for the tested subject","depends_on":"CP-0065 Q7"}` against `input.json` (`base_report_digest: "sha256:old"`, `tested_report_digest: "sha256:stale"`, with no raw report bytes or expected tested digest). Because `bytes_sha256` is absent/identical in the adapter, `p09/input.json` cannot currently be distinguished from a valid report (`p04-report-digest-binding`) or from missing bytes (`tested-digest-unverifiable`).
- **Answer merged in `#153`:**
  - `health-followon-decisions.md` CP-0065 Q7 / `health.md` §7 Q7: Raw bytes of base and tested reports are hashed independently (`sha256(bytes)`). When tested report bytes exist and do not match the declared `tested_report_digest`, admission refuses with `status: "unknown"`, `code: "TN-HEALTH-PROVENANCE"`, `detail.reason: "tested-digest-mismatch"`; when bytes or declared digest are absent/null, it refuses with `detail.reason: "tested-digest-unverifiable"`.
  - `health-followon-decisions.md:232`: *"Keep `unknown`. Supply actual tested report bytes and a digest that differs for `tested-digest-mismatch`; with absent bytes assert `tested-digest-unverifiable` instead. Remove the dependency marker once the fixture distinguishes them."*
- **Exact case update implied:**
  - Update `p09/input.json` to provide raw `tested_report_bytes` (or distinct `tested_report_bytes_sha256`) differing from `tested_report_digest` (and optionally a sibling variant with absent bytes).
  - Remove `"depends_on": "CP-0065 Q7"` from `p09/expected.json` and align `expected.json` with `status: "unknown"`, `code: "TN-HEALTH-PROVENANCE"`, `detail.reason: "tested-digest-mismatch"` (and remove the legacy reason wording once aligned).
- **Recommendation:** **Approve `health.md §7 Q7` and request the independent author update `p09/input.json` (supply actual tested bytes / differing digest) and `p09/expected.json` (`TN-HEALTH-PROVENANCE`, `tested-digest-mismatch`, remove `depends_on`).**
