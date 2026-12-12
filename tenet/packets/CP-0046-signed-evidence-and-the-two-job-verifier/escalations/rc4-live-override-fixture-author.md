---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved-mishra}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Live CI override proof needs a distinct fixture author

> Work item `CP-0046` · Stop signal: missing fixture identity · Lowest level that can decide: Owner

## What was attempted

- On 2026-12-12, the private sandbox's target policy mapped the sole Owner entry, `ved-mishra`, to `vedprakash-m`, also the active fixture-author login.
- The sandbox collaborators permission endpoint returned `permission: none` for `vemishra_microsoft`. Local CP-0019 author and approver dry runs passed, but neither provisions an account.

## Where it rubs

- [CI §6 override proposal](https://github.com/vedprakash-m/tenet/pull/200) requires a forge-verified reply from an eligible Owner who did not author the PR. The [implementation draft](https://github.com/vedprakash-m/tenet/pull/204) exercises that restriction locally. A fixture opened as the existing Owner login cannot prove the accepted-waiver path.
- [CI §10](../../../specs/tech-spec/ci.md#10-outcomes) requires a failed check for unavailable required controls. The live proof needs to observe both that failed conclusion and the separately signed, no-credit waiver.

## Resolution

1. Hold the live override proof until the Owner chooses the release path and a distinct author is available. Continue signature verification and the other sandbox proofs when their own inputs arrive.
2. Recommend that Ved arrange for a distinct collaborator with enough sandbox access to open the failed fixture PR. Ved can post the proposed waiver as the existing eligible Owner. No change to the sandbox Owner mapping or signing setup is necessary for that option.
3. If Ved chooses to ship the override in 0.3.1, carry this identity requirement with the deferred proof.

## Completeness checklist

- [x] Names the proposed contract and the governing failure outcome.
- [x] Records the observed identity limitation and the account access needed.
- [x] Names the Owner as the lowest decision level.
- [x] Lists holding the affected proof first.
