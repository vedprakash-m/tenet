---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Escalation — CP-0039 indicator policy fields and repository adoption

> Work item `CP-0039` · Stop signal `conflicting requirements` · Lowest level that can decide `owner`

## What was attempted

Checked the 0.1.x build contract, definition v6 approved in PR #11 and recorded in L-0039, and the indicator policy at `aecd7653c4cd5ba44a725d01a88de89d08db1678`. Counted 90 independent cases with exact expected results. [PR #135, D2](https://github.com/vedprakash-m/tenet/pull/135) records L-0055's CP-0024 dependency lift.

## Where it rubs

- [Technical spec §6.1](../../../specs/tech-spec.md#61-tenetyaml-governance-plane) declares indicator fields `{kind, check, metric, population?, direction?, rule_scope?, scope, area, max_new?, tolerance, owner?}`. [Definition v6 §3.1](../definition.md#31-committed-baseline--indicator-kinds-r-175-r-176) defines scalar `unit` and `population`, hashes `unit` for AB-4, and [§3.3](../definition.md#33-rollout-applicability-r-177-noise--tool-neutral-inputs-cimd-2-10) reads `I.mode` for AB-1. The [scalar case](../../../../pkg/conformance/health/n16-exact-sub-micro/input.json) supplies `unit` and `mode` and omits `metric` and `scope`. The [finding-set case](../../../../pkg/conformance/health/p01-unrelated-docs/input.json) supplies `scope` and `max_new` and omits `metric` and `tolerance`. A closed policy schema based on §6.1 would reject both inputs before their R-175 acceptance behavior could run.
- The 0.1.x build contract includes info-only dogfooding. The Owner requested `advise` and a first baseline in the feature PR, and the builder rules say “Never edit … `tenet.yaml`.” The current repository policy has no health indicators, and the specification pins checks and indicator policy to the target's `tenet.yaml`. Repository adoption needs an explicit policy edit authorization or a separate Owner-authored policy change under R-103.

## Resolution

1. Stop implementation and leave packet state as recorded. The dispatch reserves packet moves to the Owner.
2. The Owner confirmed that `health.md`, definition v6 (L-0039), and all 90 independent cases govern the indicator policy fields. CP-0039 may clarify only the `health` row in §6.1 and must identify that clarification in the PR body for the Owner's approval.
3. `tenet.yaml` remains outside the builder's scope. The Owner will enable advise mode and record the first repository baseline in a separate `change-policy` PR after CP-0039 merges.
4. The Owner identified [PR #135](https://github.com/vedprakash-m/tenet/pull/135) as the citation for the L-0055 dependency lift. Resume CP-0039. Start CP-0022 once the CP-0039 PR is open.

## Completeness checklist

- [x] Quotes the conflicting policy fields and identifies R-175, AB-1 and AB-4.
- [x] Names the stop signal and points to exact case inputs on the checked base.
- [x] Names the Owner as the decision maker.
- [x] Lists stop as the first option.

## Build resumed — shared mapper and scope digest

Applied the authorized one-row §6.1 clarification. The ALG-15 mapper and both consumer changes compiled. A one-off Windows harness matched all five exact `map-diff` projections (`n06`, `p04`–`p07`). `node --test test/architecture.test.ts` passed four tests and failed the dependency assertion at `test/architecture.test.ts:219`: `src\reports\weakening.ts may not import ../specs/diff-mapper.js`.

- [AB-2](../definition.md#4-acceptance-items) calls for a shared `src/specs/diff-mapper.ts` replacing the private Git diff parsing in both `src/specs/touched.ts` and `src/reports/weakening.ts`. [ALG-15](../../../specs/tech-spec/health.md#3-touched-scope-and-rename-diff-mapper-alg-15) repeats that placement. [Tech spec §1](../../../specs/tech-spec.md#1-architecture) says `src/reports/` may import `types`, `core`. The test enforces that boundary. The Owner's current authorization limits tech spec edits to the §6.1 health row.
- [ALG-16](../../../specs/tech-spec/health.md#2-health-evaluation-and-tamper-routing-alg-16) defines exact `scope_digest` objects for both indicator kinds, each containing `area_source_digest`. The [same-scope case](../../../../pkg/conformance/health/p15-new-file-same-scope/input.json) supplies a synthetic component in `digest_inputs`, which proves how to combine it with the other fields. The contract does not specify how the verifier and a report producer independently derive that component from target `tenet.yaml` or CODEOWNERS. For example, hashing the source file and hashing the canonical effective area definition give different persistent baseline keys even for the same policy. AB-3 and AB-4 depend on that value matching across producer and verifier.

1. Stop at the architecture failure and unresolved digest contract. Preserve the in-progress work on the isolated branch and leave packet state as recorded.
2. Ask the Owner to authorize placing the shared Git mapper under `src/core/` while keeping the specified entry point in `src/specs/`, or authorize the architecture rule change needed for the dependency as written.
3. Ask the Owner to specify the pinned bytes or canonical object for `area_source_digest` in the explicit-area and CODEOWNERS cases. This determines whether unrelated policy edits invalidate existing baselines.

### Owner resolution

1. Put the shared mapper in `src/core/` and retain `src/specs/diff-mapper.ts` as a re-export. Both consumers use the shared implementation under the existing architecture rule.
2. Hash the pinned area's effective definition as `sha256(RFC 8785 {source, area, patterns})`. For `tenet.yaml`, use the area's `paths` in written order. For `codeowners`, use the patterns of the lines assigning to the area, in file order. Exclude owners, decision rights, and `wip`. Last-match-wins effects are part of `area_paths`. The independent fixtures retain their synthetic digest inputs.
3. Include the ALG-16 and §6.1 clarifications in the PR description for the Owner's approval. Push the branch for the coordinator to open the PR, then start CP-0022.
