---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Live override needs a recorder contract

> Work item `CP-0046` · Stop signal: missing live binding for a gate-changing decision · Lowest level that can decide: Owner

## What was attempted

- Checked current main `e2c974caa739d7d9fed829f988ce866a62c2f3df` for the live override path. The Owner authorized a separately reviewed fix and another candidate if this path was missing.
- `requiredOutcome` implements the historical classifier and labels an active override `accepted-without-verification`. The production recorder does not call that classifier. Its forge reply admission accepts `/tenet waive` only for an `accept-health-regression` request. The health waiver does not exercise the generic CI override.
- The [sandbox admission replay](https://github.com/vedprakash-m/tenet-sandbox/actions/runs/49008076104) installed published rc.3 using the target lock's registry integrity. Its otherwise eligible synthetic reply returned no decision for `override` and a waiver for `accept-health-regression`. This records the admission limitation. The replay issued no live waiver or signed receipt.

## Where it rubs

- [CI §6](../../../specs/tech-spec/ci.md#6-decisions-and-proof) specifies the decision kind, proof strength, and default expiry. It does not define the generic override request and reply, who can authorize which failed controls, or the exact waiver scope. The existing health reply has a different declared meaning.
- [CI §10](../../../specs/tech-spec/ci.md#10-outcomes) and [R-217](../../../specs/prd/tooling.md) specify the recorded label and require `failure` for an unavailable required control. The historical classifier returns neutral for an override, while GitHub treats neutral as satisfying a required check. The live recorder needs a contract for how the waiver is represented alongside the failed check and bound to the signed evidence.

## Resolution

1. Hold the live override proof and release gate. Continue the rc.3 and sandbox checks that do not depend on it.
2. Recommend a forge-verified waiver from an eligible Owner for one named failed control, bound to the repository, PR, tested revision, evaluation and target policy. Reuse the decision request system with a distinct override name and explicit expiry. Specify the command or native review accepted for that request, who may act and which controls are waivable.
3. Keep the required forge check failed when a required control is unavailable. Recommend recording the waiver as `accepted-without-verification` in the signed evidence with no verified credit. Any change that lets this waiver satisfy a required check would need a separate change to R-217 and CI §10.
4. After the contract is decided, add a regression for a valid waiver and rejected expired, unauthorized and mismatched waivers, obtain independent review, and prove the wiring on a further registry candidate.

## Completeness checklist

- [x] Names the missing live input, proof and outcome contract.
- [x] Names the governing CI sections and the lowest decision level.
- [x] Lists holding the affected proof first.
