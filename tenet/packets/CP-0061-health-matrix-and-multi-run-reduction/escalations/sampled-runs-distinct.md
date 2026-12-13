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

Rebased the decision brief on main `1dabd551965245a30ea849c6a60ab0353c2df483` and compared the proposed sample rule with the independent case merged in #147. The independent author then corrected the p04 case to `matrix-agree` under the Owner's decision.

## Where it rubs

The [packet definition](../definition.md) cites GPT R4 F8 and MAI R4 F2. It says to reject overlapping selectors, concatenate `samples` under `matrix-agree`, and restrict `matrix-distinct` scalars to additive numerator and denominator reduction. The [merged build contract](../../../specs/plan/0.1.x.md#cp-0061--matrix-and-multi-run-reduction--r-175-r-176) has the same mode split. The independent case `health-cp-0061/p04-sampled-runs-samples` originally supplied equal `src/**` selectors under `matrix-distinct` while expecting concatenated samples; the independent author corrected it to `matrix-agree`.

## Resolution

1. The Owner decided on 2026-12-11 that the independent positive sample case uses `matrix-agree`. Its normalized `samples` concatenate in shard order and equal values at distinct positions remain distinct.
2. No new overlap rule applies. `matrix-distinct` still refuses equal or overlapping selectors through the existing `overlapping-selector` rule.
3. The corrected case and the negative overlapping-selector case prove both parts of the decision.

## Completeness checklist

- [x] Names the conflicting source, rule and independent case.
- [x] Names the Owner as the lowest level that can settle it.
- [x] Records the Owner's 2026-12-11 decision and the independent author's p04 correction to `matrix-agree`.
