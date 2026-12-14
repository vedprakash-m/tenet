---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["tenet/packets/CP-0024-release-0-1-0/**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["tenet/packets/CP-0024-release-0-1-0/**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["tenet/packets/CP-0024-release-0-1-0/**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["tenet/packets/CP-0024-release-0-1-0/**"], flags: []}
---
# Escalation: release kit digest raw-byte policy

> Work item: `CP-0024 / PR #193` · Stop signal: conflicting requirements and a required acceptance-basis change · Lowest level that can decide: `Owner` · Decision: raw file bytes

## What was attempted

- Merged `origin/main` into PR #193 with a normal merge at local commit `ee40ad577e6a40c0f87968e546f4553c6ed74774`; no conflict occurred.
- Updated the existing fake runner fixture from 0.2.0 to 0.3.0 after the main merge so the actual core and fixture can form an exact pair.
- Ran `npm test -- test/release`: 17/17 passed.
- Packed and proved the 0.3.0 core/runner fixture pair: exact versions and dependency, with 64 stable schema IDs.
- The Owner resolved the conflict in favor of hashing each kit file's raw bytes and applying that policy consistently to release, runtime verification, and lock generation.
- Kept PR #193 draft, left its remote head unchanged, and did not modify `.github/workflows/release.yml`.

## Where it rubs

- `tech-spec/contracts.md` (`tenet.lock`, L2) requires: "`kit_sha256` hashes sorted `<path>\0<sha256>` after CRLF/CR→LF normalization (`kit/` is UTF-8 text)."
- `src/core/hash.ts:11-18` implements the same policy: `sha256` normalizes CRLF for string input, and `sha256Text` converts bytes to UTF-8 and normalizes both CRLF and CR before hashing.
- `src/policy/kit.ts:100-105` hashes kit files through `sha256Text`, so the CLI verifies normalized text bytes.
- `src/install/writes.ts:138-152` reads UTF-8 kit content and hashes it through `sha256Text`, so lock generation also uses the normalized policy.
- `test/policy/policy.test.ts:273-274` is accepted evidence that an LF kit and the same kit written with CRLF must have the same digest.
- The requested CP-0024 review fix originally said `scripts/release/pair.mjs` must hash raw file bytes to match the CLI, but at that time the CLI still normalized text. Applying only the release change would have created a mismatch.
- The Owner resolved the contract change: exact kit bytes are now authoritative, so CRLF and LF variants intentionally have different `kit_sha256` values.

## Resolution

1. Stop only if raw-byte implementation or proof cannot be applied consistently across the accepted contract, CLI, installer, release helper, locks, and tests.
2. Update the L2 contract and accepted CRLF test to require exact-byte hashing.
3. Change runtime verification, lock generation, and release packing together; refresh only affected pins/fixtures; prove equality for the same raw bytes and inequality for CRLF versus LF.

## Completeness checklist

- [x] Quotes the exact conflicting specification, implementation, and acceptance-test lines.
- [x] Names the stop signal and the merge/proof evidence.
- [x] Names Owner as the level that must resolve the L2 acceptance basis.
- [x] Lists `stop` as the first option.
