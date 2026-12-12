---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# rc.2 sandbox proof prerequisites

> Work item `CP-0046` · Stop signal: proof needs a policy change or external input · Lowest level that can decide: Owner

## What was attempted

- Located the existing rc.1 sandbox fixtures, the CI §10 outcomes, the recorder's decision handoff, and the public-key verification interface. Prepared local timeout and stale-delivery fixtures while [the rc.2 source](https://github.com/vedprakash-m/tenet/pull/177) is under review.

## Where it rubs

- The current sandbox default-branch policy has no health indicators. The trusted base drives the signed verify path. A fixture cannot prove the optional-health outcome without a base that has an optional indicator. The release assignment prohibits editing `tenet.yaml`.
- The shipped recorder has no caller of `requiredOutcome` to apply an override. Its separate health-waiver path does not emit the CI §10 `accepted-without-verification` result. A live override proof needs the accepted waiver source, how it binds to the failed control and revision, and the allowed effect on the forge check determined at the contract level.
- The decision capture CLI emits “decision needed” for unobservable capture input. That alone does not establish that a live decision was re-requested and recorded. A live signed proof needs the accepted observable input and how an unobservable decision is to be re-requested. The distinct CP-0019 second-identity approval replay is deferred by L-0058 D2.
- The configured receipts identify `sandbox-2026-12`. The verifier also needs the corresponding trusted Ed25519 public key. The prior evidence PR identifies the key ID but does not expose the public key location.
- The isolated clean control proved a separate recorder defect. The signed check returned failure because it counted an advisory citation-mode diagnostic as a refusal. The fix is [#182](https://github.com/vedprakash-m/tenet/pull/182). The reviewed rc.2 tag points to the original fix set. Another registry candidate would refresh the same s13 hashes, and the current exception names only rc.2 and final 0.3.0.

## Resolution

Ved's 2026-12-11 decisions, relayed by the Captain, authorize the three s13 hash updates for later candidates and the optional advisory indicator on an isolated sandbox base. They accept the recorded unobservable-decision replay as the 0.3.0 proof, with the live re-request deferred to 0.3.1 under L-0058 D2. The trusted public key is to be supplied at `.tenet/keys/sandbox-2026-12.pub`. The generic live override remains required and its recorder contract gap is recorded in the adjacent rc.3 escalation.

1. Keep the affected rows open while the available rc.2 checks run.
2. Recommend that the Owner supply an isolated sandbox base with an optional advisory indicator. Keep the default policy out of the fixture.
3. Recommend that the Owner confirm the live re-request and override acceptance boundaries. A missing override integration should be fixed with a contract-bound regression before its live result is counted. An isolated classifier result can be recorded separately.
4. Recommend that the Captain or #175's author provide the already used public verification key through an approved location. Use the public key alone with `verifyReceipt`.
5. Recommend an independently reviewed rc.3 after the clean-control fix lands, with the same exception for the three version-dependent s13 hashes. Re-run the signed control using that published candidate.

## Completeness checklist

- [x] Names the missing inputs and governing outcomes.
- [x] Names the Owner as the decision maker for policy and contract changes.
- [x] Lists pausing the affected proofs first.
