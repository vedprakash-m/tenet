---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# CP-0060 durability build readiness

> CP-0060 · R-178 · **Needs Owner approval** · Code inspected at `284fab6e9a430979d060c65dca13431bfbb1d68b`

## What was attempted

Compared the proposed rules and CP-0060 contract with current code and the independent cases. R-178 asks for lines rewritten or reverted within 30 days by agent definition and work type. Existing report and health inputs have different authority from historical lineage. [Proposed Q1–Q10](../../../specs/tech-spec/health.md#4-durability) · [CP-0060 contract](../../../specs/plan/0.1.x.md#cp-0060--30-day-durability-view--r-178)

## Where it rubs

| Proposed slice | Current code and work ready after approval |
| --- | --- |
| Q1, Q6 · State and exact replay | `src/core/hash.ts` provides canonical JSON and the command context provides a clock. Add the explicit day-window reducer, the versioned rebuildable cache and fixed-`as_of` replay proofs. Keep per-origin counts, first outcomes and gaps through 60 days inclusive. The 45-day open-line cache cannot drop eligible origins aged 46–60 days from denominators. A late timestamp change that needs pruned detail triggers replay. |
| Q4, Q5, Q9 · Lineage | `mapDiff` returns before/after paths, rename status, binary flags, and zero-context hunk ranges. On first-parent steps, require its resolved base to equal the chosen parent. Carry only surviving origins across renames, start new origins for inserted lines and keep the first outcome per origin. Add whole-blob size checks because the mapper's return type does not expose blob line counts. Revert classification needs the commit-message declaration plus inverse-hunk confirmation, which the mapper does not decide. |
| Q10 · History | Board has a first-parent Git walk for its existing view and Git helpers resolve commits. Add a pinned, bounded page reader with explicit completeness for durability. Page 250 is a transport bound. Continue across complete pages and report missing or unavailable spans without inventing origins. |
| Q1 · Board and cache | The board has an injected clock, a JSON command envelope and existing renderers. Add a dedicated read-only `--durability` view and its `holding`, `uncertain`, `incomplete` result rules. The cache is derived data. Respect the current explicit-fetch boundary for network activity. |
| Q2, Q7 · Late integration time | Current Git tooling can support commit-time fallback and the existing SDK can verify signed receipt bytes. Current source has no `work.integrated` ingestion contract. Prove the reducer against injected **accepted** integration facts, including late time replacement on both sides of the age calculation. Production authority and the accepted integration clock need the CP-0063 OQ-63-2 decision or another explicitly approved source. Receipt arrival alone is never the integration time or a new `as_of`. |
| Q3, Q8 · Attribution | An existing work record can give a work type. It cannot establish an accepted origin-commit/agent attribution revision. CP-0037 is parked and the plan names it as a prerequisite. Build the reducer's typed accepted-revision interface and conflict fixtures after approval. Wiring real backfills needs CP-0037's authority and explicit supersession contract. Keep ambiguous affected origins in the unknown cohort. |

[Mapper](../../../../src/core/diff-mapper.ts) · [Board](../../../../src/commands/board.ts) · [Canonical hashing](../../../../src/core/hash.ts) · [Independent cases](../../../../pkg/conformance/health-cp-0060/README.md)

Two independent expected results still hold the rules open. `p04-delayed-integration` expects `unknown` with `depends_on: CP-0060 Q7`. `p05-delayed-human-agent-backfill` expects `unknown` with `depends_on: CP-0060 Q8`. Approved authoritative inputs would resolve those placeholders, but the cases need the independent track to specify the binding or supersession proof and exact aggregate outcome. The current p04 fixture supplies a late receipt timestamp with null initial integration time. It cannot by itself distinguish a verified integration time from a delivery time. The build contract's “inclusive 20,000-line threshold” also needs precise test wording. Q4 makes 20,000 admissible and marks 20,001 oversize. Test both sides and the terminal newline rule. [Independent questions](../../../../pkg/conformance/health-cp-0060/QUESTIONS.md)

## Resolution

Hold implementation and preserve the existing independent expectations pending the Owner. If Q1–Q10 are approved, build the pure reducer and cache, Git reader, and board view with dated gaps and injected accepted facts. Then connect the approved integration and attribution providers when available. Keep the current health gate, overlay, and signer outside this packet. Have the independent track align p04/p05 and confirm the 20,000/20,001 boundary before claiming the complete packet proof.

Suggested Owner answer.

```text
CP-0060 = approve health §4 Q1–Q10, 20,000 admissible, reducer first, require approved live integration and attribution sources and independent p04/p05 updates
```

## Completeness checklist

- [x] Names buildable pieces, current code reuse, and live authority dependencies.
- [x] Identifies unsettled independent expectations without changing them.
- [x] Records holding the implementation before the Owner's decision.
