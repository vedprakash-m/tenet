---
packet: CP-0039
version: 1
---
# CP-0039 preflight · Health indicators and ratchet

Sources checked on 2026-12-13: `origin/main` at `392f722cf40f29c05d1aecc971b93085154ef041`, CP-0039 definition v6, the 0.1.x build row, [health §§1–3](../../specs/tech-spec/health.md#1-health-schemas-and-inputs), the proposed follow-on rules, CP-0060–CP-0065 packet records, the independent health cases, and the decisions in [L-0039](../../ledger/L-0039-first-shaping-cycle.md) and [L-0055](../../ledger/L-0055-parallel-build-after-0.2.0.md).

This preflight is a dispatch and decision map. It does not add normative behavior. CP-0039's core is the adjudicated v6 contract; the follow-on rules and packet order remain subject to the Owner's decisions below.

## Current basis

| Basis | What is settled for this preflight | What is still unresolved |
|---|---|---|
| Core scope | CP-0039 covers committed baseline-relative `scalar` and `finding_set` indicators, `R-176` architecture checks, the shared `ALG-15` mapper, applicability, advisory-first rollout, R-203 waivers, tamper routing, R-177 counters, the proof card, and information-only dogfooding. See [the definition](definition.md#2-scope-documented-limitations--deferrals) and [health §§1–3](../../specs/tech-spec/health.md#1-health-schemas-and-inputs). | CP-0039 is authorized to build now, and its CP-0024 block is lifted by L-0055 D2. The remaining question is record hygiene: `packet.yaml` still says `stage: commit`, `status: parked`, and `blocked_by: [CP-0024]`, while its history includes the 2026-11-24 move to `active`. |
| Acceptance | Definition v6 supplies AB-1–AB-10. The independent suite supplies 43 positive and 47 negative exact-projection cases in [`pkg/conformance/health/`](../../../pkg/conformance/health/README.md). | No separate detailed CP-0039 build-contract section appears under the 0.1.x build-contract headings; the Owner should confirm that the plan row plus definition v6 and the applied health text are the complete dispatch basis. |
| Core trust limit | Enforcement is limited to admitted `tenet-health-json` or `sarif`; raw LCOV/Cobertura and all `touched_lines` findings stay advisory. R-176 catches only observable omissions. | Silent omission detection, protected execution, matrix reduction, merge-time atomicity, automatic tightening, durability, and paired-hunk enforcement are intentionally outside the core. |
| Follow-ons | All six packets are parked behind CP-0039. Their plan entries identify their scope, fixtures, and proving shape. | CP-0060–CP-0062 and CP-0065 have proposed rules marked as needing Owner approval. CP-0063 and CP-0064 retain OQ-63-1–6 and OQ-64-1–5 as explicit contract blockers. |

## Required inputs, interfaces and evidence

| Input or interface | Required content and authority | Evidence needed before a core claim closes |
|---|---|---|
| Pinned target policy | The target `<base>` `tenet.yaml` owns lane checks, indicator modes, tolerances, `max_new`, report/check identity, tool name/version/config digest, area definitions, architecture modules, owners, and protected inputs. Report-supplied thresholds, modes, waivers, tool identity, area ownership, and module maps have no authority. See [health §1](../../specs/tech-spec/health.md#1-health-schemas-and-inputs). | AB-1 policy fixtures: applicability, lane/check requiredness, missing-baseline failure versus advisory unknown, and no policy narrowing. |
| Committed baseline | `.tenet/health-baseline.json` is read from `<base>`, keyed by area and indicator, and changed only through the approved `change-policy` path in the core. The schema and semantic projection distinguish scalar limits from multiset allowances. See [health §1](../../specs/tech-spec/health.md#1-health-schemas-and-inputs). | AB-4/AB-5 exact arithmetic, zero-baseline, stale-baseline, per-path and per-fingerprint goldens; AB-8 protects the baseline and policy surfaces. |
| Subject and diff | The checked subject is pinned; `ALG-15` derives `merge-base(base_sha, tested_sha)..tested_sha`, isolated attributes/configuration, raw binary detection, rename mapping, and zero-context hunks. See [health §3](../../specs/tech-spec/health.md#3-touched-scope-and-rename-diff-mapper-alg-15). | AB-2 hostile-config, `.gitattributes -diff`, rename overflow, CRLF, advanced-target, and cross-platform fixtures, including consumers that currently have private diff parsers. |
| Admitted health report | One raw report per `checks.<name>` run and one authoritative check per indicator. `tenet-health-json` and SARIF must carry complete scope metadata; LCOV and Cobertura normalize identically but remain advisory. Bounds are 50 MiB, root-container depth 64, and 20,000 raw items. See [health §1](../../specs/tech-spec/health.md#1-health-schemas-and-inputs). | AB-3 positive reports and malformed, conflicting, incomplete, overridden and oversized negatives; all SARIF runs must contribute. |
| Touched scope and architecture | The same pinned mapper supplies `touched_files`, `area`, and advisory `touched_lines`; the architecture evaluator uses target-owned modules plus an admitted sorted graph and the prescribed SCC witness. See [health §§2–3](../../specs/tech-spec/health.md#2-health-evaluation-and-tamper-routing-alg-16). | AB-5 and AB-6 verify no cross-area credit, no line-count bypass, observable omissions, overlapping cycles, and unknown module/endpoints. |
| Waiver and owners | R-203 binds a `Decision` to one `evaluation_id`, area owner, reason and expiry; verify/assure self-waive rules and 30-day default expiry apply as written. Area owner selection is the sorted, closed policy set. See [health §2](../../specs/tech-spec/health.md#2-health-evaluation-and-tamper-routing-alg-16). | AB-7 valid, wrong-area, missing-owner, stale-evaluation, self-waive, exact-expiry and replay cases. |
| R-103, lifecycle and card | Protected surfaces and attributed suppressions route separately; R-177 counters are rolling and deduplicated; the card keeps essential regressions/tamper visible and stores overflow in records. See [health §2](../../specs/tech-spec/health.md#2-health-evaluation-and-tamper-routing-alg-16). | AB-8–AB-10 tamper goldens, owner-routing and sample-threshold cases, and unconfigured/all-unknown/at-limit/shared-head/overflow cards. |
| Deterministic publication | Canonical JSON/digests, ASCII sorting, LF/CRLF handling, exact arithmetic, the injected clock, and existing evidence/CI result shapes must agree across reader, evaluator, reducer, and renderer boundaries. | Exact expected projections in the independent suite; platform runs should show the same logical diff and card bytes. |

### Follow-on prerequisites

These are dependencies of the parked packets, not implied additions to CP-0039:

- CP-0060 also needs CP-0037 attribution.
- CP-0061 needs the accepted matrix manifest and per-kind reducer rules.
- CP-0062 needs CP-0046 signing for writes and recovery.
- CP-0063 needs CP-0035 candidate binding and CP-0046 evidence; its relationship to CP-0062's proposed predecessor and recovery rules remains an Owner decision.
- CP-0064 needs CP-0046 and the CP-0061 slot identity before matrix checks can claim complete protected coverage.
- CP-0065 requires an admitted base/report binding; it may support complete single-report evidence without CP-0061/CP-0064, but must not grant credit to unsupported matrix or protected-supervision claims.

## Key risks and mitigations

| Risk | Mitigation or explicit boundary |
|---|---|
| **Packet metadata drift.** CP-0039's packet fields do not reflect the recorded active/ready state and L-0055 D2's lifted dependency. | Record the metadata reconciliation through the Owner's chosen move process. This does not reopen whether CP-0039 may build: L-0055 D2 settled that it does. |
| **Untrusted or incomplete reports appear complete.** Core can detect reported and expected-scope omissions, but cannot prove a subject did not omit an edge while claiming `complete: true`. | Keep the CP-0039 honest limit explicit. Do not grant CP-0064's protected-runner guarantees in core, and withhold enforcement credit when proposed CP-0064 controls become required but are unavailable. |
| **Diff results hide changed tests or move allowances across ownership.** Git configuration, attributes, renames, line shifts, and cross-area moves can change the admitted scope. | One shared attribute-isolated mapper, raw-byte binary detection, no line-count skip, equal-area-only rename credit, and AB-2/AB-5 red-team cases. |
| **A producer changes the basis while evaluating it.** Report metadata, scope, tool identity, policy tolerance, target branch, or waiver can drift from the pinned subject. | Pin all authority to `<base>` or the checked subject, route config/provenance findings distinctly, and move atomic pre-merge re-checking into CP-0063 rather than promising it from core. |
| **Existing baseline debt becomes a floor but improvements are masked.** Element aggregation or stale baselines can hide regressions or let an improvement in one key offset a different key. | Apply the exact per-key `max(0, current - allowance)` predicate and exact scalar arithmetic; treat baseline improvements as advisory staleness, not as permission to narrow the committed floor. |
| **R-177 noise counters or waivers make the gate less trustworthy.** Weak minimum samples, duplicate evaluations, self-waiver, or stale expiry can turn lifecycle controls into bypasses. | Keep counter deduplication and owner/sample thresholds in core; keep waivers evaluation-specific and expiry-bound; leave merge-wide exception state to CP-0063. |
| **Deferred packet coupling causes incompatible schemas or repeat work.** Matrix slot identity, runner receipts, baseline recovery, merge recovery, and paired hunk evidence all bind the same report/evaluation coordinates. | Agree on the packet interfaces in order below. Earlier packets may not reserve fields for a later contract that the Owner has not approved; later packets must reject unsupported combinations rather than silently treating them as complete. |
| **Draft follow-on rules are mistaken for approved behavior.** The proposed sections contain concrete recommendations but repeatedly state that they need Owner approval. | Keep every proposal marked unresolved in this PR. Dispatch only a follow-on packet whose plan contract and conflicting independent cases have been reconciled by the Owner. |

## Proposed dependency and packet order

The plan's packet numbers are identifiers, not a safe serial build order. A conservative partial order is:

```text
CP-0039
  ├─ CP-0060  (also CP-0037; observational and independently releasable)
  ├─ CP-0061 ── CP-0064 matrix support (also CP-0046)
  ├─ CP-0062  (also CP-0046) ── CP-0063 recovery rule, if approved (also CP-0035 and CP-0046)
  └─ CP-0065  (recommended after the CP-0061/CP-0064 evidence boundary is settled)
```

| Order | Packet | Why here | Dependency or gate to confirm |
|---:|---|---|---|
| 1 | CP-0060 | It is an observational view over CP-0039/ALG-15 and does not change gate authority. It can run whenever CP-0037 attribution is ready. | Approve the ten durability questions and reconcile the independent incomplete-span, oversize-path, delayed-receipt and attribution fixtures. |
| 2 | CP-0061 | It establishes shard, slot and report-admission identity before any protected or paired consumer has to interpret multi-run evidence. | Approve the remaining matrix rules in [health-followon-reduction §5](../../specs/tech-spec/health-followon-reduction.md#5-matrix-and-multi-run-reduction), including diagnostics and non-additive behavior. Q8's sampled-runs decision is already recorded and p04 was corrected to `matrix-agree`; that stale plan sentence is not a dispatch blocker. |
| 3 | CP-0062 | It establishes the signed automatic-tightening and predecessor-recovery protocol that CP-0063 is already expected to reuse, pending approval. CP-0046 must be available. | Approve reset epochs, CAS/recovery, signed orphan handling, semantic `health_basis_digest`, and the two proposed diagnostic registrations. |
| 4 | CP-0064 | It binds pinned reports to protected execution. Its matrix-completeness path belongs after CP-0061; single-report supervision may proceed independently once CP-0046 and the trust boundary are ready. | Resolve OQ-64-1–5: protected capability labels, receipt placement/shape, silent-omission telemetry, failure classification, and one receipt per matrix slot. |
| 5 | CP-0065 | Keeping it after CP-0061 and CP-0064 prevents an enforceable line-level ratchet from gaining an accidental matrix/supervision promise. If the Owner wants it earlier, it must remain opt-in and complete single-report only, with matrix or missing-supervision combinations resolving `unknown`. | Approve the paired input, base/tested report digests, canonical hunk map, one-to-one occurrence pairing, and wrong-hunk-scope behavior in [health §7](../../specs/tech-spec/health.md#7-paired-hunk-finding-ratchet). |
| 6 | CP-0063 | It is the merge-boundary consumer of the settled baseline, candidate, signed evidence, runner and recovery contracts. If the Owner adopts CP-0062's proposed recovery semantics, approve that interface first; CP-0063's independent merge work need not otherwise wait on CP-0062 completion. | Resolve OQ-63-1–6: synchronous authority, integration records, missing/late receipts, R-143 aggregation, race results, and predecessor conflicts. CP-0035 and CP-0046 must be usable. |

CP-0060, CP-0061 and CP-0062 may begin in parallel after the Owner confirms D2–D3 and their own content decisions, subject to CP-0037/CP-0046. CP-0064's matrix path waits for CP-0061, while its single-report path can start independently. CP-0063 waits for the CP-0062 recovery decision only if D5 adopts that shared rule; otherwise it retains the separately approved CP-0063 recovery contract. CP-0065 may move ahead of CP-0064 only by explicitly retaining the single-report/unsupported-combination boundary; that is the main sequencing choice for the Owner.

## Owner decisions

1. **D1 · CP-0039 metadata repair.** Record how `packet.yaml` should be reconciled with L-0055 D2: CP-0039's CP-0024 block is already lifted and its build is already authorized, so this is a record update rather than a new dispatch decision.
2. **D2 · Core dispatch basis.** Confirm that definition v6, health §§1–3, AB-1–AB-10 and the 90 independent cases are the complete CP-0039 implementation contract, with no changes from CP-0060–CP-0065 incorporated into core.
3. **D3 · Follow-on order.** Approve the partial order above, or decide that CP-0065 should precede CP-0064/CP-0061 under the complete single-report-only limitation.
4. **D4 · CP-0060–CP-0062 and CP-0065 content.** Approve or revise the proposed durability, matrix, tightening and paired-hunk rules linked from their build contracts; resolve the listed independent-case conflicts before dispatch.
5. **D5 · CP-0063 authority and recovery.** Decide OQ-63-1–6, including whether CP-0063 formally depends on the approved CP-0062 predecessor/recovery protocol.
6. **D6 · CP-0064 trust boundary.** Decide OQ-64-1–5 and the exact protected evidence required before a report, matrix slot, architecture graph or baseline-tightening input earns enforcement credit.

Until D2–D3 and the follow-on questions are decided, the preflight proposes no follow-on packet movement and treats every follow-on proposal as unresolved. The CP-0039 metadata repair follows the already recorded L-0055 decision.
