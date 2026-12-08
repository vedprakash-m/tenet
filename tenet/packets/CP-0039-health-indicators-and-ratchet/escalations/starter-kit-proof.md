---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Escalation — the starter verifies against the checkout kit

> Work item `CP-0039` · Stop signal `change needs separate proof change` · Lowest level that can decide `owner`

## What was attempted

Kit schemas are required by AB-1 and AB-3. All 90 independent health cases passed locally on Windows, and the recorder integration test confirmed an enforced regression fails CI. The branch was pushed at `8a149970ef35abbe26ba1f0c1bbbd4bdb95dd64f`.

## Where it rubs

- The [starter lock](../../../../examples/starter/tenet.lock) records the released 0.2.0 tarball integrity. Before the kit changed, the lock's kit digest matched `origin/main`.
- The [starter test](../../../../test/install/starter.test.ts) invokes the checkout's `dist/cli.js`, which resolves the checkout kit. Adding packet-owned kit files changes the hash while the starter lock still points at the released kit. The check returns `TN-KIT-EDITED` at `examples/starter/tenet.lock`.
- The existing A-14 waiver allows the starter's checkout kit digest to advance independently of the released tarball integrity.

## Resolution

The Owner pointed to A-14 as the existing resolution. CP-0049 and the 0.2.0 release used the same refresh (`6b3dde8` and `d0624fe`). Set `kit_sha256` to the checkout kit digest and update the manifest's `tenet.lock` hash. Retain the released tarball integrity and the existing starter test.

## Completeness checklist

- [x] Identifies the packet requirement and the failing test.
- [x] Records the pinned digest and the diagnostic.
- [x] Names the Owner as the decision maker.
- [x] Records the applicable waiver and the resolution.
