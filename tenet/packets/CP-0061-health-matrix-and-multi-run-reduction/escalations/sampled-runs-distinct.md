---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {state: draft, digest: null, flags: []}
  where-it-rubs: {state: draft, digest: null, flags: []}
  resolution: {state: draft, digest: null, flags: []}
  completeness-checklist: {state: draft, digest: null, flags: []}
---
# CP-0061 sample reduction conflicts with the independent case

> Work item CP-0061 · Stop signal conflicting acceptance evidence · Lowest level Owner

## What was attempted

Rebased the decision brief on main `1dabd551965245a30ea849c6a60ab0353c2df483` and compared the proposed sample rule with the independent case merged in #147.

## Where it rubs

The [packet definition](../definition.md) cites GPT R4 F8 and MAI R4 F2. It says to reject overlapping selectors, concatenates `samples` under `matrix-agree`, and restricts `matrix-distinct` scalars to additive numerator and denominator reduction. The [merged build contract](../../../specs/plan/0.1.x.md#cp-0061--matrix-and-multi-run-reduction--r-175-r-176) has the same mode split. The independent case `health-cp-0061/p04-sampled-runs-samples` supplies equal `src/**` selectors under `matrix-distinct` and expects `status: pass` with three samples. Its inputs and expected output cannot both satisfy the merged rule.

## Resolution

1. Stop dispatch against the disputed case until the Owner decides. Leave the spec and case as recorded.
2. Authorize the independent author to correct the positive sample case to `matrix-agree` with equal selectors, or approve a separate advisory sampling rule that permits overlapping selectors under explicitly stated conditions.
3. After the decision, have the independent author prove the approved sample case and keep a negative case for ordinary overlapping distinct scopes.

## Completeness checklist

- [x] Names the conflicting source, rule and independent case.
- [x] Names the Owner as the lowest level that can settle it.
- [x] Lists stop first.
