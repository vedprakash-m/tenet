---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# The rc.2 starter upgrade needs a protected golden refresh

> Work item `CP-0046` release candidate · Stop signal: conflicting requirements · Lowest level that can decide: Owner

## What was attempted

- Compared current main `6f5b67d66a952f084a9a35fba7a75dbadee12607`, [release draft #161](https://github.com/vedprakash-m/tenet/pull/161) at `86bf49c2b4944c8fd555fda0288b7024fd4c2245`, and the [rc.1 tag source](https://github.com/vedprakash-m/tenet/commit/042d1bb9a49c2b1a3fb69dd67da37ed53d9a826e). Both release drafts change the s13 expected inventory.

## Where it rubs

- Release instruction 1 says, “Bump to 0.3.0-rc.2 and update examples/starter (tenet.lock, manifest, the onboard-inventory expected file) the same way 042d1bb did.”
- The same assignment says, “never edit pkg/conformance.” The expected inventory is `pkg/conformance/scenarios/s13-ux-walkthrough-new/expected/04-onboard-inventory.json`. The rc.1 commit changed the exact `.gitattributes`, `.gitignore`, and `AGENTS.md` hashes there. The scenario runner compares those inventory values with the golden.

## Resolution

**Resolved.** The Owner authorized, as relayed by the Captain, regenerating those three hashes on the rc.2 candidate and on the final 0.3.0 release. The s13 scenario produced the hashes from the installed files. The exception covers only those three values in the existing inventory golden.

1. Candidate preparation paused at the protected golden.
2. The Owner granted the narrow exception described above.
3. Candidate preparation resumed with the existing scenario assertions.

## Completeness checklist

- [x] Quotes the conflicting instructions and names the protected file.
- [x] Names the stop signal and the two release sources that change the file.
- [x] Names the Owner as the decision maker.
- [x] Lists stopping as the first option.
