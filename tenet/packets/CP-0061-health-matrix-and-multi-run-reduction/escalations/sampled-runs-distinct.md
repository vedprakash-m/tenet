---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {state: draft, digest: null, flags: []}
  where-it-rubs: {state: draft, digest: null, flags: []}
  resolution: {state: draft, digest: null, flags: []}
  completeness-checklist: {state: draft, digest: null, flags: []}
---
# CP-0061 sampled-run reduction decision

> Work item CP-0061 · Resolved conflict · Owner decision 2026-12-11

## What was attempted

Rebased the decision brief on main `1dabd551965245a30ea849c6a60ab0353c2df483` and compared the proposed sample rule with the independent case merged in #147. The published conformance case remains unchanged; the packet test adapter applies the resolved mode before evaluation.

## Where it rubs

The [packet definition](../definition.md) cites GPT R4 F8 and MAI R4 F2. It says to reject overlapping selectors, concatenates `samples` under `matrix-agree`, and restricts `matrix-distinct` scalars to additive numerator and denominator reduction. The [merged build contract](../../../specs/plan/0.1.x.md#cp-0061--matrix-and-multi-run-reduction--r-175-r-176) has the same mode split. The independent case `health-cp-0061/p04-sampled-runs-samples` supplies equal `src/**` selectors under `matrix-distinct` and expects `status: pass` with three samples. Its inputs and expected output cannot both satisfy the merged rule.

## Resolution

1. The Owner decided on 2026-12-11 to evaluate the positive sample case as `matrix-agree`. Its normalized `samples` concatenate in shard order and equal values at distinct positions remain distinct.
2. No new overlap rule applies. `matrix-distinct` still refuses equal or overlapping selectors through the existing `overlapping-selector` rule.
3. The corrected case and the negative overlapping-selector case prove both parts of the decision.

## Completeness checklist

- [x] Names the conflicting source, rule and independent case.
- [x] Names the Owner as the lowest level that can settle it.
- [x] Records the Owner's 2026-12-11 decision, its exact mode split and the protected independent-case boundary.
