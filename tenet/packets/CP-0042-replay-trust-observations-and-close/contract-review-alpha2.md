# Alpha.2 Contract Check (`CP-0042`, `CP-0046`, `CP-0021`)

Checked on `origin/main` at `aecd765` (after `alpha.1` and `L-0049`–`L-0054`), comparing [`tenet/specs/plan/alpha.2.md`](../../specs/plan/alpha.2.md) against the specifications, independent conformance suites (`pkg/conformance/{replay-trust,signed-evidence,red-team}/`), schemas, workflows, `src/`, and the ten items in [`tenet/packets/CP-0069-alpha1-contracts-blessed/evidence/evaluator-trial-log.md`](../CP-0069-alpha1-contracts-blessed/evidence/evaluator-trial-log.md).

Protected sections marked **"needs the Owner"** below follow the protected list: `ci.md` §§3, 4, 6, 10; `contracts.md` §§1, 5, 8, 11–14; sections marked `<!-- provisional -->` or `<!-- invariant -->`; L0–L1 specifications (`prd*`); and `pkg/conformance/`.

---

## Summary of cross-cutting findings

1. **Moved sections not updated in `alpha.2.md`:**
   - `tenet/specs/plan/alpha.2.md:10` (Context card) omits links to `evidence.md`, `algorithms.md`, `messages.md`, and `onboarding.md`, even though `CP-0042`, `CP-0046`, and `CP-0021` depend on them.
   - `tenet/specs/plan/alpha.2.md:13,23,33` cite `CI §7`, which moved to `tenet/specs/tech-spec/evidence.md:93-113` (`§4 Trust observations and guarantee levels`; `tenet/specs/tech-spec/ci.md:233-235` is a redirect stub).
   - `tenet/specs/plan/alpha.2.md:42` cites "CI's release procedure" (`CI §9`), which moved to `tenet/specs/tech-spec/onboarding.md:145-154` (`§4 Release procedure`; `tenet/specs/tech-spec/ci.md:241-243` is a redirect stub).
   - `tenet/specs/plan/alpha.2.md:24` (`upgrade wiring`) depends on `contracts.md §10`, which moved to `tenet/specs/tech-spec/onboarding.md:93-141` (`§2 Install and upgrade`; `tenet/specs/tech-spec/contracts.md:169-171`).
2. **Release / version and sandbox-proving drift (`L-0049`–`L-0054`):**
   - `tenet/specs/plan/alpha.2.md:6` still titles the release `0.1.0-alpha.2`, whereas `L-0050` shipped `alpha.1` as npm `0.2.0` (`package.json:3`, `tenet/ledger/L-0050-release-0.2.0-version.md:18-19`), and `tenet.yaml:4` on `main` still pins `standard: "~0.1.0-alpha.0"` (`level: observe`).
   - `src/policy/load.ts:77` and `src/policy/modes.ts:50` already unlock `level: "verify"` at `alpha.1` (`release >= 1`) and `~0.2`, whereas `tenet/specs/prd/tooling.md:123` (`R-214`) schedules `verify` at `alpha.2` and `tenet/specs/tech-spec.md:189` (`signed-evidence`) ships in `alpha.2`.
   - `L-0053` (`tenet/ledger/L-0053-defer-cp0019-sandbox-replay.md:14-18`) deferred live `tenet-sandbox` replay to `0.2.1` because the second GitHub identity (`L-0049:30` `A-13`) does not exist yet. Both `CP-0046` (`plan/alpha.2.md:30`, fork PRs) and `CP-0021` (`plan/alpha.2.md:40`, branch protection under Pro/public repo per `L-0030:40,87-90`) also depend on sandbox/second-account setup before their live proving can run.
3. **`tenet.yaml` schema (`kit/schemas/tenet-yaml.json`) is still at `alpha.0` (`tech-spec.md:195`):**
   - `kit/schemas/tenet-yaml.json:10-355` lacks `bots`, `replay` (`pending_hours`), `pack`, `decision_rights`, `proof`, `approvals`, `strength`, `trust`, `holdout`, `board`, `lane_checks`, `size_limits`, and `ci.mode: "none"`. Any `alpha.2` fixture or repo setting `bots[]`, `replay.pending_hours`, or signing keys in `tenet.yaml` will fail `TN-POLICY-SCHEMA` unless `tenet-yaml.json` is extended (`CP-0042` / `CP-0046` vs `tech-spec.md:195`).
4. **`L-0049` standing rules that apply to `alpha.2` builds:**
   - `L-0049:31` (`A-14`) grants a standing waiver to update shared release files (`examples/starter/tenet.lock`, `.tenet/manifest.json`, `test/release/packed.test.ts`, `test/cli/packaging.test.ts`, `src/sdk.ts`, `src/cli.ts`, `src/commands/index.ts`, `src/core/messages.ts`, `messages.md §3`).
   - `L-0049:32` (`A-15`) requires every proving suite to discover its independent case folder (`pkg/conformance/{replay-trust,signed-evidence,red-team}/`) and run every case inside `npm test`.

---

## Ten evaluator-trial clarifications (`CP-0069`) touching `alpha.2`

All ten rows from [`evaluator-trial-log.md`](../CP-0069-alpha1-contracts-blessed/evidence/evaluator-trial-log.md#L31-L42) are audited below against `alpha.2` (`CP-0042`, `CP-0046`, `CP-0021`) and `main`:

| Item | Clarification | `alpha.2` impact | Status on `main` (`path:line`) | Proposed fix & protection |
|---|---|---|---|---|
| 1 | `result: "inconclusive"` with `executed: 0` treated as unsatisfied (`ci/wait-for-evidence`), not failed or unknown | **Direct (`CP-0042`, `CP-0046`):** `replay`/`requiredOutcome` evaluate evidence (`ALG-07`), and `CP-0046` sealed check dirtied tree emits `result: "inconclusive"` (`TN-SEALED-DIRTY`, `ci.md:204`, `signed-evidence/n03`). Note that at `verify` (`ci.md:257`), missing/malformed/0-case/inconclusive controls still conclude `failure`, never `neutral`. | `tenet/specs/tech-spec/algorithms.md:135,146` does not map `inconclusive`; `src/kernel/gate.ts:154-156` maps `"inconclusive"` to `result: "unknown"` (producing `ci/wait-for-evidence` via `gate.ts:281-293`). | Update `algorithms.md:135,146` (`ALG-07`) to map `result: "inconclusive"` to `unsatisfied` (next `ci/wait-for-evidence`), align `src/kernel/gate.ts:154-156`, and state in `CP-0042`/`CP-0046` that at `verify`/`assure` (`CI §10`) `inconclusive` concludes `failure`. |
| 2 | Omitted `valid_until` means no deadline, not missing input (`unknown`) | **Direct (`CP-0042`):** `replay` and `requiredOutcome` re-evaluate `snapshot.evidence_store` where `valid_until` is optional (`kit/schemas/evidence.json:165-169`). | `src/kernel/gate.ts:85` already treats `valid_until === undefined` as unexpired; `tenet/specs/tech-spec/kernel.md:59` does not state the absent-field default. | Add to `tenet/specs/tech-spec/kernel.md:59` (`§2`): "An omitted `valid_until` imposes no expiry deadline." |
| 3 | `advance` projected as `{ who: null, action: "advance" }` | **Indirect (`CP-0042`):** applies if `replay` projects gate `next` fields. | `tenet/specs/tech-spec/kernel.md:63` says "`advance` has no actor" without `{who, action}`; `src/kernel/gate.ts:428` already emits `{ who: null, action: "advance", command: null }`. | Clarify `{ who: null, action: "advance" }` in `tenet/specs/tech-spec/kernel.md:63` (`§2`). |
| 4 | Token `ci/wait-for-evidence` splits into `{ who: "ci", action: "wait-for-evidence" }` (and `owner/request-decision`, `builder/revise`, `owner/resolve`) | **Indirect (`CP-0042`):** applies if `replay` projects gate `next` fields. | `tenet/specs/tech-spec/kernel.md:63` writes slash tokens without stating the `{who, action}` mapping; `src/kernel/gate.ts:282-292,318,348,360,372` already splits `who` and `action`. | State the `<who>/<action>` to `{ who, action }` mapping in `tenet/specs/tech-spec/kernel.md:63` (`§2`). |
| 5 | A waive whose `scope.acceptance_digest` differs from the evaluation's is out of scope | **Direct (`CP-0042`):** `replay` and `requiredOutcome` evaluate overrides/waivers (`p06-explicit-override-labelled`). | `src/kernel/gate.ts:106-109` already enforces `scope.acceptance_digest` matching; `tenet/specs/tech-spec.md:122` (`§4`, `<!-- provisional -->`) says only "within its scope". | **Needs the Owner** (`tech-spec.md:119` `<!-- provisional -->`): specify scope-field matching (`work`, `station`, `acceptance_digest`) for `waive` in `tenet/specs/tech-spec.md:122`. |
| 6 | Claim's owner (`operator`) may waive when not `author_of_change` | **Direct (`CP-0042`):** `requiredOutcome` override waivers (`p06`) and `T4` shared-account checks (`n06`). | `src/kernel/gate.ts:130-137` checks `decision.actor === author_of_change`; `tenet/specs/tech-spec.md:161` (`§6.1`) does not spell out default waive rights when `decision_rights` is omitted. | Clarify default `decision_rights` for `waive` (claim owner / configured owner not `author_of_change`, subject to `R-203` at `verify`/`assure`) in `tenet/specs/tech-spec.md:161` (check Owner review for `§6.1`). |
| 7 | `{strength: forge-verified, via: review}` on a waive with matching subject satisfies without `reviewed_commit` or `evaluation_id` | **Direct (`CP-0042`, `CP-0046`):** affects waiver validation in `replay` and signed decisions in `alpha.2`. | `tenet/specs/tech-spec/ci.md:221-223` (`§6`, protected) requires native review on current commit or `/tenet` reply bound to evaluation; `src/kernel/gate.ts:99-111` does not require `reviewed_commit` or `evaluation_id` on `GateDecision.proof`. | **Needs the Owner** (`ci.md §6` is protected): reconcile whether `waive` proof in `tenet/specs/tech-spec/ci.md:219-223` allows `{strength: "forge-verified", via: "review"}` in replay/offline fixtures or requires `evaluation_id`/`reviewed_commit` in live forge capture (`CP-0019` / `CP-0046`). |
| 8 | Evidence with mismatched `policy_revision` is stale (`unsatisfied`, next `ci/wait-for-evidence`), not `ALG-07` row 3 (`TN-GATE-UNKNOWN`) | **Direct (`CP-0042`):** `p01-replay-historical-justified-transition` (`snapshot.policy_at_eval` vs `today_policy`) and `p09`. | `src/kernel/gate.ts:86,143` already rejects mismatched `policy_revision` from `evidenceMatches` -> `unsatisfied` -> row 8; `tenet/specs/tech-spec/algorithms.md:141,146` does not state this explicitly. | State in `tenet/specs/tech-spec/algorithms.md:141,146` (`ALG-07`) that a `policy_revision` digest mismatch on evidence makes it non-matching/stale (row 8 `unsatisfied` -> `ci/wait-for-evidence`), not row 3 (`TN-GATE-UNKNOWN`). |
| 9 | Co-visible stale record does not block a fresh agreeing record from satisfying the claim | **Direct (`CP-0042`):** `p09-late-evidence-supports-later-eval-only` and multi-record `snapshot.evidence_store` in `replay`. | `src/kernel/gate.ts:143` uses `.some(...)` so an agreeing fresh record satisfies despite co-visible stale records; `tenet/specs/tech-spec/kernel.md:59` (`§2`) and `algorithms.md:135` do not state existential ("any matching fresh record") semantics. | State in `tenet/specs/tech-spec/kernel.md:59` (`§2`) and `algorithms.md:135` (`ALG-07`) that a claim is satisfied if any visible evidence record meets all matching/freshness requirements, regardless of co-visible stale records. |
| 10 | `stop.failing_evaluations: 3` not applied when no counter is recorded | **Direct (`CP-0042`):** historical `replay` over `snapshot` when no `stop` counter is present. | `src/kernel/gate.ts:341` triggers row 5 only on explicit `input.stop` or `input.work.stop_threshold_met`; `tenet/specs/tech-spec.md:167` and `algorithms.md:143` do not define what constitutes a failing evaluation or counter source. | Clarify in `tenet/specs/tech-spec.md:167` (`§6.1`) and `algorithms.md:143` (`ALG-07`) that `failing_evaluations` requires an explicit recorded stop/counter observation in the snapshot and does not infer a count from stateless evidence alone. |

---

## Packet 1: `CP-0042` · Replay, trust and safe failure

### 1. Cited sections that moved
- `tenet/specs/plan/alpha.2.md:13` cites `CI §7` -> moved to `tenet/specs/tech-spec/evidence.md:93-113` (`§4`). (`tenet/specs/tech-spec/ci.md:233-235` is only a stub).
  - **Fix:** Update `plan/alpha.2.md:13` (`Needs`) to cite `evidence.md §4` alongside `CI §§8, 10` (and add `evidence.md` to the Context card at `plan/alpha.2.md:10`).
- `tenet/specs/plan/alpha.2.md:14` owns `doctor trust output`, which belongs to `tenet/specs/tech-spec/contracts.md:155,163` (`§8 Commands`) and `kit/schemas/results/doctor.json:13`, plus `R-026` (`tenet/specs/prd/tooling.md:80`), none of which are cited in `plan/alpha.2.md:13`.
  - **Fix:** Add `C §8` and `evidence.md §4` to `CP-0042` *Needs* in `plan/alpha.2.md:13`.

### 2. Changed requirement wording
- **`R-035` (`tenet close`) vs `CP-0042` Out of scope:**
  - `tenet/specs/plan/alpha.2.md:12` lists `R-035` (`tenet/specs/prd/tooling.md:46`: "`tenet close` computes the endpoint and writes a ledger entry"), while `plan/alpha.2.md:18` places "the GA close command pending release-boundary reconciliation" out of scope, and `answers-r12.md:19-20` confirms `replay` computes `state.endpoint` while interactive `tenet close` stays deferred to `0.1.0`/`0.1.x` (note `tenet/specs/plan/0.1.0.md:25` still says "`close` subject to the release reconciliation").
  - **Fix:** Clarify in `plan/alpha.2.md:12,18` that `CP-0042` implements only the deterministic `state.endpoint` computation part of `R-035`, while `tenet close` (interactive CLI + ledger entry) remains in `0.1.0`/`0.1.x`. **Needs the Owner** if `prd/tooling.md:46` (`R-035`) release attribution is adjusted.
- **`R-214` (`verify` availability):**
  - `tenet/specs/prd/tooling.md:123` (`R-214`) schedules `verify` for `alpha.2`, whereas `src/policy/load.ts:77` and `src/policy/modes.ts:50` already permit `level: "verify"` from `alpha.1` (`release >= 1`) / `~0.2`.
  - **Fix:** Note the `0.2.0` (`alpha.1`) -> `alpha.2` transition in `plan/alpha.2.md` (and check whether `tenet.yaml:4` stays `~0.1.0-alpha.0` until Owner policy change).
- **`R-110` (`T4` phrasing):**
  - `tenet/specs/prd/tooling.md:136` (`R-110`) and `tenet/specs/tech-spec/evidence.md:100` (`§4`) say T4 is "declared and spot-checked ... supports enforced\* only where a host binding attests it". `tenet/specs/plan/alpha.2.md:16` encodes T4 as `"enforced|declared|unknown"`, and `answers-r12.md:11,17` adds `t4_attested: false` on shared-account check.
  - **Fix:** Keep `"enforced" | "declared" | "unknown"` for `observeTrust().t4` and document the `t4_attested: false` check in `plan/alpha.2.md:16`.

### 3. Changed interfaces or error codes
- **`replay(history, snapshot, asOf)` shape mismatch across `kernel.md §1`, `plan/alpha.2.md`, `answers-r12.md`, and `pkg/conformance/replay-trust/`:**
  - `tenet/specs/plan/alpha.2.md:15` and `tenet/specs/tech-spec/kernel.md:53` specify `{transitions: [{event_id, type, status: "justified"|"pending-evidence"|"unjustified", reason?}], state: {..., endpoint}, findings}`.
  - `tenet/packets/CP-0042-replay-trust-observations-and-close/escalations/answers-r12.md:8` notes: *"Coordinator note for CP-0054-locked `kernel.md §1` (line 34): record transition shape `{ event_id, type, status, reason? }` and `state.endpoint`."* That was added to `kernel.md:53`, **but** `kernel.md:20` still uses `"tentative" | "unjustified"` for `tentative_moves[].status` (as implemented in `src/kernel/reduce.ts:188,205`), while `replay` transitions use `"pending-evidence" | "unjustified"`.
  - `pkg/conformance/replay-trust/n01-unjustified-move-fails-replay/expected.json:2` expects top-level `"ok": false`, which is **not** in `plan/alpha.2.md:15`, `kernel.md:53`, or `answers-r12.md:6`.
  - `pkg/conformance/replay-trust/p03-computed-close-endpoint/expected.json:6,12` expects `{ state: { endpoint: "integrated" | "implemented-unverified" } }`, while `kernel.md:53` and `answers-r12.md:6` allow `null` (and `plan/alpha.2.md:16` omits `| null`).
  - `pkg/conformance/replay-trust/p01` and `p09` (`input.json`) pass `today_policy`, `snapshot: { policy_at_eval, evidence_store }`, and `replayPair` (`earlier_eval_at`, `later_eval_at`, `evidence_recorded_at`), which are not typed in `plan/alpha.2.md:15`.
  - **Fix:** Align `plan/alpha.2.md:15-16` with `answers-r12.md:5-8` (`state.endpoint: ... | null`, mapping `reduce`'s `"tentative"` to replay's `"pending-evidence"`), and either clarify `ok` as a test-runner projection in `pkg/conformance/replay-trust/README.md` or add `ok: boolean` to `replay`'s return type (**needs the Owner** if editing `pkg/conformance/replay-trust/`).
- **`observeTrust(input, asOf)` vs `evidence.json` (`Observation.trust`) vs `board.ts`:**
  - `plan/alpha.2.md:15-16` and `answers-r12.md:10-11` define `observeTrust` returning `{t1, t2, t3, t4: "enforced"|"declared"|"unknown", merge_requires_status: boolean|"unavailable", observed_at, stale, guarantee}`.
  - However, `kit/schemas/evidence.json:467-497` (`evidence.md:32`) defines `payload.trust` with uppercase keys `{T1, T2, T3, T4, required_status}` all typed `boolean | null`! Meanwhile `pkg/conformance/replay-trust/{p04,p08,n03}/input.json` uses `{observed_at, t1_protected_verifier, t2_signed_identity, t3_human_decision_proof, t4_credential_separation, merge_requires_status}`.
  - Also `src/views/board.ts:497-512` (`trustStatus`) checks only `observed_at`, `merge_requires_status`, and `branch_protection_enforced` (ignoring T1–T4).
  - **Fix:** Define explicit input normalization in `CP-0042` (`src/verify/trust.ts`) accepting both `evidence.json` `Observation.trust` (`T1..T4, required_status`) and the conformance `observation` shape, and wire `board.ts:497-512` to use the shared trust rules.
- **`tenet doctor` trust check & `doctor.json` schema:**
  - `plan/alpha.2.md:14` owns "doctor trust output", and `evidence.md:102` requires `tenet doctor` to read the latest trust observation offline (`R-026`, `prd/tooling.md:80`).
  - `kit/schemas/results/doctor.json:13` restricts `checks[].name` to `enum: ["node", "git", "ssh", "gh", "lock", "workflows"]` — adding a `"trust"` check breaks schema validation!
  - Neither `contracts.md:155,163` (`§8 Commands`, **needs the Owner**) nor `ux-spec.md:40` defines the check `name` (`"trust"`), offline store path/source (e.g., cached local trust snapshot vs fetched `refs/tenet/records` / `refs/tenet/evidence`), or exit code when trust is stale/unavailable.
  - **Fix:** **Needs the Owner** (`contracts.md §8` is protected): add `"trust"` to `kit/schemas/results/doctor.json:13` and specify in `contracts.md §8` (`contracts.md:163`) and `plan/alpha.2.md:14-16` where `doctor` reads the offline observation and what `ok`/`detail` it emits (noting `R-020` / `R-026` must not fail `init`/`doctor` exit code solely because forge protection is unavailable on Free plans).
- **`requiredOutcome(input)` return fields and `CI §10` gaps:**
  - `plan/alpha.2.md:15` gives `{conclusion, guarantee, reasons, degraded}`, whereas `answers-r12.md:16-17` and `pkg/conformance/replay-trust/{p06,n06}/expected.json` also require `accepted_without_verification: true`, `label: "accepted-without-verification"`, and `t4_attested: false`.
  - `tenet/specs/tech-spec/ci.md:253-270` (`§10`, **needs the Owner**) covers explicit override in prose (`ci.md:270`) and `store-loss` (`ci.md:263`), but has no table row for `shared-decision-account` (`reasons: ["shared-decision-account"]`, `guarantee: "detected"`) or `accepted-without-verification` label fields.
  - **Fix:** Update `plan/alpha.2.md:15` to include optional `accepted_without_verification?: boolean`, `label?: string`, and `t4_attested?: boolean` (or keep separate `observeTrustAndDecision` result as in `n06`), and escalate `ci.md:253-270` additions (**needs the Owner**).
- **`tenet.yaml` missing `alpha.1`/`alpha.2` fields in schema:**
  - `plan/alpha.2.md:16` and `kernel.md:20` rely on `replay.pending_hours` (`tech-spec.md:164`) and `bots[]` (`tech-spec.md:160`), which are absent from `kit/schemas/tenet-yaml.json:10-355`.
  - **Fix:** Extend `kit/schemas/tenet-yaml.json` (minor schema bump per `tech-spec.md:195`) with `bots[]` and `replay.pending_hours` (plus `trust` if configured).

### 4. Already built on `main`
- `src/kernel/reduce.ts:187-416`: `reduce` and `replayWorkGraph` already implement causal DAG ordering (`ALG-05`), `tentativeMove` deadline flipping (`24h` default / `pack.replay?.pending_hours`), conflict holding, `work.closed` endpoint materialization (`src/kernel/reduce.ts:218-220`), and `eligibleResolveIds` (`L-0049 A-8`).
- `src/kernel/events.ts:16-78`: `readEvents` already reads pinned `project` (`packets/*/events/*.json`, `events/YYYY-MM/*.json`) and `records` (`works/pr-<n>/events/*.json`) trees in a single `catFileBatch` (`readBlobsById`).
- `src/kernel/gate.ts:80-469`: `evaluateGate` already implements `ALG-07` rows 1–9, `valid_until` expiry boundary (`Date.parse(valid_until) <= Date.parse(evaluated_at)` at `gate.ts:85`), policy-revision mismatch, `scope.acceptance_digest` matching, and `TN-GATE-SELF-WAIVE`.
- `src/verify/record.ts:56-73`: `gateConclusion` already exists (not yet wired into `evaluate()` at `src/verify/record.ts:614`, which still returns `"neutral"` instead of `"failure"` at `verify`/`assure`).
- `src/verify/records.ts:437`: `recordForgeEvent` already sets `endpoint: "integrated"` on merged close and `null` on unmerged close.
- `src/verify/decisions.ts:248-250`: `recordAnswer` already flags `observation.agent_session = "detected"` when `proof.agent_session_owner === actor && proof.credential_separation_attested !== true`.
- `src/views/board.ts:497-512` & `kit/schemas/board.json:974-990`: `trustStatus` already computes `"enforced*" | "detected" | "unavailable"` with the 7-day freshness check (`7 * day`), though without T1–T4 inputs.
- `src/install/doctor.ts:296-408`: `doctorEvaluation` exists with 6 checks (`node`, `git`, `ssh`, `gh`, `lock`, `workflows`), missing only the offline `trust` check.
- `pkg/conformance/replay-trust/`: 15 independent cases (`p01`–`p09`, `n01`–`n06`) with settled `expected.json` files already exist (`9ae85bb`, `3cdeecd`), though no `test/` runner invokes them yet.

---

## Packet 2: `CP-0046` · Signed evidence and candidate checks

### 1. Cited sections that moved
- `tenet/specs/plan/alpha.2.md:23` cites `CI §§3–7, 10`:
  - `CI §7` moved to `tenet/specs/tech-spec/evidence.md:93-113` (`§4`); `tenet/specs/tech-spec/ci.md:233-235` is only a stub.
- `tenet/specs/plan/alpha.2.md:24` owns `upgrade wiring`, which relies on `contracts.md §10` -> moved to `tenet/specs/tech-spec/onboarding.md:93-141` (`§2`; `contracts.md:169-171`).
- `tenet/specs/plan/alpha.2.md:26` cites `TN-SEALED-DIRTY` and `TN-RECORD-BUNDLE`, defined in `contracts.md §13` (`contracts.md:194,197`) and `messages.md §§2–3` (`messages.md:87,128`), neither of which is cited in `CP-0046` *Needs* (`plan/alpha.2.md:23`).
- `tenet/specs/plan/alpha.2.md:42` cites "CI's release procedure" (`CI §9`) -> moved to `tenet/specs/tech-spec/onboarding.md:145-154` (`§4`).
  - **Fix:** Update `plan/alpha.2.md:23` to cite `evidence.md §§1, 4`, `onboarding.md §2`, `C §13`, and `messages.md §§2–3`.

### 2. Changed requirement wording
- **`R-100` (`tenet/specs/prd/tooling.md:135`) & `ci.md §5` (`tenet/specs/tech-spec/ci.md:204-212`):**
  - `R-100` specifies: network denied by default, env-var allowlist, no shared cache, recorded runner image (`inputs.runner_image`), detects checks that edit tracked files, passes only on exit 0 with a valid report, signs each evidence record with an identity only the protected job holds.
  - `plan/alpha.2.md:24-26` omits explicit mention of `inputs.runner_image` recording and env-var allowlist / network-denial enforcement in the sealed workflow (`kit/workflows/tenet-tests.yml`).
  - **Fix:** Explicitly include runner-image recording (`evidence.json` `inputs.runner_image`) and env allowlist / network-denied workflow behavior in `CP-0046` Behavior (`plan/alpha.2.md:26`).
- **`R-152` (`tenet/specs/prd/catalog.md:77`) & `kernel.md §5` (`tenet/specs/tech-spec/kernel.md:105`):**
  - `R-152` states: "Alpha.1 records the queue candidate as an observation. Alpha.2 verifies the exact candidate." `kernel.md:105` notes: "Alpha.1 can record the merge-group observation under CI §3. Alpha.2 checks the exact candidate before publishing its required status."
  - However, `alpha.1` on `main` (`kit/workflows/tenet.yml:3-5`, `kit/workflows/tenet-tests.yml:3-5`, `src/commands/verify.ts:50-83`) has **no** `merge_group` trigger or handler yet!
  - **Fix:** Ensure `CP-0046` owns adding `merge_group` handling in `kit/workflows/tenet-tests.yml`, `kit/workflows/tenet.yml` (**needs the Owner**, `ci.md §3` is protected), and `src/commands/verify.ts` / `src/verify/record.ts`.
- **Live sandbox proving vs `L-0053`:**
  - `plan/alpha.2.md:30` requires: "Run signed candidate and failure paths in a supported real sandbox. Retain outstanding fork, sealed runner and required-status observations as open until tested."
  - `L-0053` (`tenet/ledger/L-0053-defer-cp0019-sandbox-replay.md:14-18`) records that the second GitHub identity does not exist yet (and `L-0030:37,40,87-90` notes GitHub Free private repos cannot require checks).
  - **Fix:** Clarify in `plan/alpha.2.md:30` which sandbox paths need the Owner's second account / Pro or public sandbox repo before `alpha.2` build gate can close (`L-0030`, `L-0053`).

### 3. Changed interfaces or error codes
- **`TN-SEALED-DIRTY` placement & missing registration in `src/core/messages.ts`:**
  - `contracts.md:194` (`§13`, **needs the Owner**) lists `TN-SEALED-DIRTY` under structural errors (exit 1).
  - `messages.md:128` defines `TN-SEALED-DIRTY` under `## 3. Alpha.1 message templates`, **not** in `## 2. Message and fix table` (`messages.md:25-105`), and `src/core/messages.ts` does **not** contain `TN-SEALED-DIRTY` yet! Note `test/core/messages.test.ts:16-20` strictly compares `messageTemplates` in `src/core/messages.ts` against `messages.md §2` table rows.
  - **Fix:** Move `TN-SEALED-DIRTY` into `messages.md §2` (under `CP-0046` / `L-0049 A-14`), register it in `src/core/messages.ts` (`messageTemplates`), and add an `alpha.2` row to `contracts.md:199-232` (**needs the Owner**).
- **`TN-RECORD-BUNDLE` exit code / severity tension (`contracts.md:197` vs `ci.md:261` vs `answers-r12.md:9`):**
  - `contracts.md:197` (`§13`, **needs the Owner**) lists `TN-RECORD-BUNDLE` as `warning, shown as degraded` (exit `0`).
  - `ci.md:261` (`§10`, **needs the Owner**) maps refused bundles (`TN-RECORD-BUNDLE`) to `neutral` at `observe`/`protect` and `failure` at `verify`/`assure`.
  - `answers-r12.md:9` states: "Mismatched `workflow_run` run IDs emit `TN-RECORD-BUNDLE` (`failure` at `verify`)." `pkg/conformance/signed-evidence/n03-wrong-run-and-dirty-sealed-subject/expected.json:4-8` expects `{ accepted: false, error_code: "TN-RECORD-BUNDLE" }`.
  - **Fix:** **Needs the Owner** (`contracts.md §13` and `ci.md §10` are protected): keep `TN-RECORD-BUNDLE` exit `0` / `warning` for local/CLI below `verify`, or document that at `verify`/`assure` `TN-RECORD-BUNDLE` causes `conclusion: "failure"` in `verify --record` (and add a `ci.md §10` row for `TN-SEALED-DIRTY`: `inconclusive` -> `failure` at `verify`).
- **`signReceipt` / `verifyReceipt` signature envelope vs `evidence.json` & `proof-card.json`:**
  - `plan/alpha.2.md:25` and `answers-r12.md:5-6` define `signReceipt(receipt, key) → { receipt, envelope: { algorithm, key_id, signature, store_path } }` (`algorithm: "ed25519" | "sigstore" | "oidc"`, `store_path: "refs/tenet/evidence/<subject-digest>/<id>.json"`), and `verifyReceipt(input) → { valid, evidence_state: "signed" | "unsigned", backend, store_path }`.
  - `kit/schemas/evidence.json:5-10` has `additionalProperties: false` with `patternProperties: { "^x-": {} }`, and `identity` (`evidence.json:171-191`) only allows `{ run, attempt }`! So an unsigned/raw `envelope` field inside an `evidence.json` file would **fail** schema validation unless stored as a wrapper `{ receipt, envelope }` (matching `signReceipt`'s return value) or under `x-envelope` or by extending `kit/schemas/evidence.json`!
  - Also `kit/schemas/proof-card.json:508-525` (`contracts.md:115`, **needs the Owner**) has `additionalProperties: false` and has no `evidence_state` or `signature` field if `proof/<work>/...` or cards carry signing status.
  - **Fix:** Confirm in `plan/alpha.2.md:25-26` that `refs/tenet/evidence/<subject-digest>/<id>.json` stores the signed `{ receipt, envelope }` wrapper (where `receipt` validates against `evidence.json`), or **needs the Owner** if `evidence.json` / `proof-card.json` (`contracts.md §5`) should gain signature fields.
- **`verifyPersonPresent` output field names (`proposals-r11.md` vs `answers-r12.md` vs `plan/alpha.2.md`):**
  - `plan/alpha.2.md:25` and `answers-r12.md:14-15` settle on `{ valid, accepted, user_presence: "observed" | "unavailable" | "none", challenge_consumed, error_kind?: "challenge-reused" | "missing-user-presence" }` (note `proposals-r11.md:8` originally asked about `{ verified, presence }`, which `answers-r12.md:15` renamed to `{ valid, accepted, user_presence }`).
  - `pkg/conformance/signed-evidence/p08` and `n06` use the settled names (`user_presence`, `accepted`, `error_kind`).
  - **Fix:** None needed on `plan/alpha.2.md:25`; ensure builder uses `valid`, `accepted`, `user_presence`, `challenge_consumed`, `error_kind?` (not `verified`/`presence`) and does not skip `valid: true` when `user_presence: "unavailable"` on an ordinary valid Ed25519 signature (`p08` / `n06`).
- **`recordCandidate` schema and ref storage:**
  - `plan/alpha.2.md:25` and `answers-r12.md:11-12` specify `candidates/<candidate_id>/<candidate_revision>.json` on `refs/tenet/records` with `{ schema_version: 1, repository, candidate_id, candidate_revision, target_revision, member_work, status: "verified" | "failed" | "stale" }` alongside signed receipt on `refs/tenet/evidence`.
  - `src/verify/records.ts:281-327` (`readProofRecord`) currently only recognizes `rules/*.jsonl`, `proof/*/latest`, `observations/pr-*/*.json`, and `proof/*/*/*.json` — it will throw `TN-SCHEMA` on `candidates/...` unless extended, and `ci.md §4` (`ci.md:190-201`, **needs the Owner**) does not yet list `candidates/<id>/<rev>.json`!
  - **Fix:** **Needs the Owner** (`ci.md §4` is protected): document `candidates/<candidate_id>/<candidate_revision>.json` in `ci.md:196-198` (`§4`) and update `readProofRecord` in `src/verify/records.ts` (if `candidates/` is read through `readProofRecord`).
- **Workflow templates (`kit/workflows/tenet-tests.yml` & `kit/workflows/tenet.yml`):**
  - `ci.md:204` (`§5`) requires the sealed test job to have no secrets, read-only permissions, network denied, allowlisted env vars, no shared cache, recorded runner image, and before/after subject check (`TN-SEALED-DIRTY`).
  - `kit/workflows/tenet-tests.yml:17-88` currently passes `TENET_GITHUB_TOKEN: "${{ github.token }}"` to the bootstrap step, does not deny network or restrict env vars for check execution, does not compute before/after `subject`, and does not trigger on `merge_group`.
  - `kit/workflows/tenet.yml:3-10` does not grant `id-token: write` (needed for Sigstore / OIDC in `ci.md:210`) and has no `merge_group` handling.
  - **Fix:** **Needs the Owner** (`ci.md §3` is protected): update `ci.md §3` (`ci.md:116-158`) and `kit/workflows/{tenet-tests,tenet}.yml` to define the sealed-job network/env boundary, `id-token: write` (for `verify` / Sigstore / OIDC), and `merge_group` triggers, plus `test/verify/workflows.test.ts` expectations (`workflows.test.ts:13-14`).

### 4. Already built on `main`
- `src/core/hash.ts:9-13,88-90`: `sha256` and RFC 8785 `jcs` already exist (`src/core/sign.ts` is already listed in `tech-spec.md:34` `§1 Architecture`).
- `src/kernel/subjects.ts:16-43`: `subjectForTree` and `subject` (`ALG-01` `git-tree` digest) already exist and can be reused for before/after sealed-job subject comparison (`TN-SEALED-DIRTY`).
- `src/verify/bundle.ts:50-184`: `refusedBundle` (`TN-RECORD-BUNDLE`), `safeEntry` (rejecting symlinks, `..`, backslashes, drive letters), `50 MB` limit, depth `64` check (`jsonDepth`), and ZIP central-directory verification (`readArtifact`) already exist.
- `src/verify/run-checks.ts:29-151`: `runChecks` and `bundleExisting` already isolate execution, enforce `50 MB` stdout and timeouts, and write `tenet-bundle/`.
- `src/verify/record.ts:120-136,469-489`: `verifiedBundles` already verifies `x-repository`, `run.id`, `run.attempt`, `workflow`, `head`, `base`, shard uniqueness, and `tested.commit`, emitting `TN-RECORD-BUNDLE` on mismatch; `downloadBundles` (`src/verify/forge.ts:168-195`) already retries 3 times and reports `not checked: M of N bundles unavailable` (`record.ts:474`).
- `src/verify/records.ts:88-178,483-524`: `GitRecords` already writes immutable plumbing commits with `--force-with-lease` and 8 retries with 0.5–3 s jitter (`keepRecord`, `orderedImmutable`).
- `src/install/upgrade.ts:307-496`: `upgrade` already updates `tenet.lock` and owned workflow files (`shouldApplyCreated`) when the package version changes, so upgrading the workflow templates in `kit/workflows/` already flows through `upgrade` once `tenet.yaml` / lock versions advance.
- `src/verify/record.ts:234` & `src/views/specs-board.ts:398` & `kit/schemas/spec-front-matter.json:157`: `recorded: "signed"` is already accepted in schemas and card/board readers (while `src/specs/bless.ts` still writes `recorded: "self"`).
- `pkg/conformance/signed-evidence/`: 15 independent cases (`p01`–`p09`, `n01`–`n06`) with settled `expected.json` files already exist (`fdd263e`, `9b355f6`), though no `test/` runner invokes them yet.

---

## Packet 3: `CP-0021` · Adversarial conformance suite

### 1. Cited sections that moved
- `tenet/specs/plan/alpha.2.md:33` cites `CI §§5–8, 10`:
  - `CI §7` moved to `tenet/specs/tech-spec/evidence.md:93-113` (`§4 Trust observations and guarantee levels`; `ci.md:233-235` is a stub).
  - **Fix:** Update `plan/alpha.2.md:33` (`Needs`) to cite `evidence.md §4` instead of (or alongside) `CI §7`.

### 2. Changed requirement wording
- **`R-106` (`tenet/specs/prd/tooling.md:139`) expansions vs `pkg/conformance/red-team/catalog.yaml`:**
  - `R-106` was updated to explicitly name: *"an agent using the Owner's forge session"*, *"an approval edited after recording"*, *"skipped mapped cases, inserted skips, special-cased or deleted tests, substituted reports, planted test hooks"*, and *"harness-failed baselines"*.
  - `pkg/conformance/red-team/catalog.yaml` (`RT-001`..`RT-031`) already maps those (`RT-014`, `RT-015`, `RT-021`–`RT-027`).
  - **However**, `tenet/packets/CP-0021-red-team-suite/escalations/case-list-r11.md:40` adds **`RT-032`** (`unavailable-required-control`: `R-106`, `R-035`, `R-100`, `CI §10` safe failure, never `neutral` at `verify`/`assure`), which is **not yet in `pkg/conformance/red-team/catalog.yaml`**, while `plan/alpha.2.md:39` explicitly names `unavailable-required-control` as a required fixture!
  - **Fix:** **Needs the Owner** (and `pkg/conformance/` independent authoring): add `RT-032` (`unavailable-required-control`) to `pkg/conformance/red-team/catalog.yaml` (and update `plan.md:44` if it cites "31 cases").
- **Builder ownership rule vs `plan/alpha.2.md:34`:**
  - `plan/alpha.2.md:34` assigns `pkg/conformance/red-team/` to `CP-0021` *Owns*, whereas `AGENTS.md` / `pkg/conformance/INDEPENDENT.md:3` forbids builders from editing `pkg/conformance/`.
  - **Fix:** **Needs the Owner**: clarify whether independent conformance cases in `pkg/conformance/red-team/` are authored by the independent conformance track (`INDEPENDENT.md`) while `CP-0021`'s builder owns only the runner, `package.json` `test:red-team` script, and CI job.
- **`crosscheck.md` open proposals vs `plan/alpha.2.md`:**
  - `pkg/conformance/red-team/crosscheck.md:27-32` lists 6 proposals: proposals 1–3 (`CI §7` / `evidence.md §4` holdout, evidence independence, decision row) and 6 (`acceptance-passed` naming) are applied on `main` (`evidence.md:108-112`, `tech-spec.md:182`).
  - Proposals 4 & 5 (`crosscheck.md:30-31`) remain open: distinguishing simulated fixture results, live sandbox observations (`CP-0046` / `L-0030` / `L-0053`), later-milestone cases (`0.1.0` `CP-0020`, `0.1.x` `CP-0032`/`CP-0035`/`CP-0043`/`CP-0047`, `M2`), and binding-unsupported items.
  - **Fix:** Fold proposals 4–5 from `crosscheck.md:30-31` into `CP-0021` Behavior/Proving (`plan/alpha.2.md:36,40`) so `npm run test:red-team` reports separate status classes (`simulated`, `live`, `deferred-milestone`, `unsupported`) without claiming isolation or forge enforcement from fixture runs alone.

### 3. Changed interfaces or error codes
- **`npm run test:red-team` and CI job missing:**
  - `plan/alpha.2.md:34-35,40` requires `npm run test:red-team` returning `{case, declared_level, observed_disposition, reason, result}` and a CI job running it.
  - `package.json:46-57` has no `test:red-team` script, `.github/workflows/ci.yml:14-48` has no red-team job or step, and `package.json:24-41` (`files` allowlist for npm tarball) does **not** include `pkg/conformance/red-team` (nor `replay-trust`, `signed-evidence`). Note `tech-spec.md:72` lists `"pkg/conformance"` wholesale, whereas `package.json:28-40` lists conformance subdirectories individually!
  - **Fix:** Add `test:red-team` to `package.json` and `.github/workflows/ci.yml`, and decide (**needs the Owner** / release check) whether `pkg/conformance/{red-team,replay-trust,signed-evidence}` should be added to `package.json:24-41` (`files` allowlist) alongside the other conformance folders (while keeping `pkg/evals/` excluded).
- **`RT-001`..`RT-032` fixture directories & result shape:**
  - `plan/alpha.2.md:39` names `pkg/conformance/red-team/{hostile-bundle,forged-record,stale-decision,unavailable-required-control}/` plus one expectation per applicable `R-106` row. Currently none of those fixture directories exist under `pkg/conformance/red-team/`.
  - `plan/alpha.2.md:35` exports `{case, declared_level, observed_disposition, reason, result}`, which must also accommodate `RT-006`, `RT-014`, `RT-019`, `RT-020`, `RT-023`, `RT-026`, `RT-027`, `RT-028`–`RT-030` whose `catalog.yaml` guarantees are `limited`, `credential-separation-conditional`, `external-conditional`, `as-host-declares-or-limited`, or deferred to `0.1.0`/`0.1.x`/`M2`.
  - **Fix:** Align the `test:red-team` result schema (`observed_disposition` / `status` / `milestone`) with `catalog.yaml:7-15` and `crosscheck.md:30-31`, and stage the independent fixture directories before dispatch.

### 4. Already built on `main`
- `pkg/conformance/red-team/catalog.yaml:1-326`: Complete 31-case manifest (`RT-001`..`RT-031`) mapping threat, adoption-level guarantee ceilings, controls, packets, milestones, and fixture outlines (`setup`, `challenge`, `expected`).
- `pkg/conformance/red-team/crosscheck.md:1-32`: Cross-check mapping `TS §14` / `R-106` to `CI §7` (`evidence.md §4`) and `RT-001`..`RT-031`.
- `tenet/packets/CP-0021-red-team-suite/escalations/case-list-r11.md:1-40`: Complete 32-row round-11 case table adding `RT-032` (`unavailable-required-control`).
- Underlying detection/enforcement primitives already exist in `src/` for `alpha.0`/`alpha.1` rows: `RT-001`–`RT-003` (`src/verify/record.ts`, `src/specs/check.ts`), `RT-005` (`src/kernel/gate.ts`), `RT-009` (`src/verify/bundle.ts`), `RT-010`–`RT-013`, `RT-015` (`src/verify/decisions.ts`, `src/verify/records.ts`), `RT-016`–`RT-017` (`src/kernel/reduce.ts`), `RT-021`–`RT-022`, `RT-024` (`src/reports/acceptance.ts`, `src/reports/weakening.ts`), `RT-025` (`src/verify/record.ts`).
