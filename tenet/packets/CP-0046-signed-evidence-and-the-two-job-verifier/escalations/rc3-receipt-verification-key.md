---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Sandbox public key needed to verify retained receipts

> Work item `CP-0046` · Stop signal: required verification input missing · Lowest level that can resolve it: Owner

## What was attempted

- The rc.3 [clean control](https://github.com/vedprakash-m/tenet-sandbox/actions/runs/48947670265) and [optional-health run](https://github.com/vedprakash-m/tenet-sandbox/actions/runs/48947731266) both wrote records. The retained receipts name signing key `sandbox-2026-12`.
- A fresh fetch of sandbox `main` after bootstrap #21 showed no file at the approved trust path `.tenet/keys/sandbox-2026-12.pub`.

## Where it rubs

- The Owner's 2026-12-11 decision requires verification with `verifyReceipt` using the public key Ved commits at the approved path. A stored receipt alone leaves its signature unverified for this release gate.

## Resolution

1. Hold the signature proof and keep collecting the other sandbox evidence.
2. Ved commits the corresponding Ed25519 public key at `.tenet/keys/sandbox-2026-12.pub` on sandbox `main`.
3. Run `verifyReceipt` against the retained clean and failure receipts. Record the trusted key commit, evaluation IDs and verdicts.

## Completeness checklist

- [x] Names the exact required public input and path.
- [x] Links the runs and identifies the Owner as the source of trust.
- [x] Lists holding the signature proof first.
