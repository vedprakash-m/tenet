---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Escalation resolved: map CP-0065 cases to the merged proposal

> Work item: `CP-0065` · Resolution: `apply the merged #153 proposal as proposed text` · Remaining dependency: `the Owner's approval of health §7`

## What was attempted

- Built the paired-hunk ratchet (`src/verify/health-paired.ts`, wired into `src/verify/health.ts`) from the CP-0065 proposal merged by PR #153 into `tenet/specs/tech-spec/health.md` §7.
- Confirmed that `tenet/specs/tech-spec/health-followon-reduction.md` still governs only the proposed matrix and baseline-tightening work; its preamble keeps existing single-report behavior under health §§1–3. It does not create another CP-0065 status or admission vocabulary.
- Ran every independent case in `pkg/conformance/health-cp-0065/` (PR #147, branch `flash/health-followon-cases` at `515d034`) through `test/health/cp-0065/conformance.test.ts`.

## Where it rubs

1. **`n02-wrong-base-evidence` and `n03-absent-base-evidence`.** Health §7 Q3 uses `refused` for paired-input admission, not as a public health status. The paired outcome exposes `admission: "refused"` while the resulting indicator remains `unknown`, carries `TN-HEALTH-PROVENANCE`, uses `wrong-base-report` or `missing-base-report`, grants no credit, and blocks applicable enforcement through `TN-GATE-UNKNOWN`. The conformance adapter projects the admission result to the independent cases' `status`, so both cases pass without changing `pkg/conformance`.
2. **`p06-absent-matrix-supervision`.** Health §7 Q6 says unsupported matrix input or required but unobserved protected supervision gives `unknown`, no credit and `TN-GATE-UNKNOWN` for applicable enforcement. Matrix and multiple-slot input use `TN-HEALTH-INCOMPATIBLE`. This case therefore depends on the Owner's Q6 approval, as its `expected.json` states.
3. **`p09-stale-report-digest`.** Health §7 Q7 binds each report digest to its exact raw bytes, own commit, same check and approved scope. A mismatch is `unknown` with `TN-HEALTH-PROVENANCE` and `tested-digest-mismatch`; an unverifiable digest uses `tested-digest-unverifiable`. Neither earns credit. The case supplies only digest-shaped strings, so its adapter cannot establish either condition and cannot distinguish it from `p04-report-digest-binding`; that is a fixture gap, not an unanswered policy choice.
4. **Wrong hunk scope.** Health §7 Q9 explicitly requires `unknown`, `TN-HEALTH-PROVENANCE`, `wrong-hunk-scope`, and no credit when a claimed tested occurrence cannot be placed in a canonical new hunk.

Remaining implementation interpretations:

- Cases with no `allowed_count` (`p01`, `p03`, `p05`) use the base occurrence count as the committed allowance, so their adapter baseline matches the base report.
- `p06`'s supervision marker is the protected supervision prerequisite named by Q6. Before CP-0064, a complete single report per side does not otherwise require that marker.
- Target policy must explicitly opt in with `paired_hunks: true`; indicators without that opt-in stay capped at advisory behavior.

## Resolution

1. **Resolved for implementation.** Keep the paired-input admission/public-result distinction in Q3. There is no basis for adding `refused` as a public health status.
2. **Resolved for implementation.** Keep the Q7 exact-byte binding and Q9 wrong-hunk-scope outcome. `stale-base-report` is a Q3 base-evidence reason and must not be used for a tested-report digest mismatch.
3. **Resolved without changing conformance fixtures in this packet.** `n02` and `n03` are no longer `todo`: the implementation exposes admission-level `refused` while preserving indicator-level `unknown`, and both independent cases pass through the adapter's admission projection. Only `p06` and `p09` remain `todo`: `p06` still awaits the independent author update described by Q6, and `p09` cannot prove a digest condition until a fixture supplies or omits the raw tested bytes distinctly. These are not reasons to invent another policy answer.
4. **Still proposed.** All CP-0065 behavior in health §7, including the target opt-in, diagnostic routing and digest rules, remains marked **Needs Owner approval**. No proposal text is treated as blessed by this resolution.

## Completeness checklist

- [x] Maps passing `n02` and `n03` cases to the merged Q3 admission/result distinction
- [x] Maps `p06` to the merged Q6 supervision behavior and its explicit dependency
- [x] Maps `p09` to merged Q7 exact-byte verification and records the missing fixture evidence
- [x] Maps wrong hunk scope to merged Q9
- [x] Preserves the Owner-approval marker on all proposed behavior
