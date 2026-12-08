---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Escalation: npm packed-release proof times out before dependency fetch

> Work item: `CP-0046` · Stop signal: `same failure repeats 3 times` · Lowest level that can decide: `owner`

## What was attempted

- Ran the CP-0046 full suite. It reached 989/992 locally; the current PR #150-independent `p05` expectation is still the old pre-L-0056 projection, one 500-document timing case exceeded the machine threshold, and `test/release/packed.test.ts` timed out.
- Ran `test/release/packed.test.ts` by itself three times. Every run timed out at its unchanged 120-second child process limit while npm was still at `silly fetch manifest @vedprakash-m/tenet@file:../vedprakash-m-tenet-0.2.0.tgz`; no dependency fetch began.
- Verified and compacted the npm cache with `npm cache verify`. The final retry failed at the same step.
- Did not change the test, timeout, package layout assertion, or install command.

## Where it rubs

- Repository rule: do not weaken, skip or delete a test, and run the full suite before pushing.
- `test/release/packed.test.ts` requires the packed package to install and execute inside 120 seconds.
- The repeated local failure occurs in the package-manager transport step before the test reaches Tenet's installed CLI. No CP-0046 source change is involved in the npm stall.

## Resolution

1. Stop: do not claim this local full-suite run is green or alter the test to hide the timeout.
2. Keep the CP-0046 implementation local and let the exact PR CI run on the three isolated GitHub runners.
3. Owner decision if local proof must be mandatory: provide a supported npm cache/host environment that completes the unchanged install, or approve a separate test-infrastructure change through its own packet.

## Completeness checklist

- [x] Names the stop signal and three repeated timeout observations
- [x] Quotes the unchanged test command and the exact npm step
- [x] Names `owner` as the lowest level that can resolve a test-infrastructure or policy change
- [x] Lists `stop` as the first resolution
