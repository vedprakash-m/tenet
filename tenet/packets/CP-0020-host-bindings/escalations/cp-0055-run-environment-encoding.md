---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: "Ved"}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Escalation: Encode absent CP-0055 run environment values

> Work item: `CP-0020 / pr-194` · Stop signal: `conflicting requirements` · Lowest level that can decide: `owner`

## What was attempted

- PR #194 at `68337163630c11f590578e3eb99d59c27ee7779f` implements the six R2-E3 environment keys and validates the documented status and version values.
- MAI-2's independent review reproduced two real CP-0055 requests that CP-0020 cannot interpret: no USD cap sends `usd_cap: null`, and a command or versionless adapter sends `host_version: null`.
- CP-0055 at `77bc671af08fb281acd9e3b551cb53e725ad89c7` still emits those nullable values from `runner/src/runner.ts`.

## Where it rubs

- CP-0055 R2-E3 says `run.started` carries `environment (adapter, host version, platform, tested, allow_untested, usd_cap)`, but does not define the representation when the cap or host version is absent.
- CP-0055 R2-E6 says an adapter version with no `MAJOR.MINOR.PATCH` match is `unknown`, while the runner currently emits `null`.
- CP-0055 R2-E7 says an enforced cap records `usd_cap: declared` and an unenforced cap records `usd_cap: unenforced`, while the runner currently emits `null` when no cap is configured.
- CP-0020's R2-D13 recorder cannot safely choose or normalize one of these encodings without adding semantics absent from the shared specification.
- R2-D13 also leaves exact persisted formats unspecified for `run_id`, the actor chain's card entry, `recovery_action`, subrun `step`, cost `unit` and cost `basis`. The runner's runtime choices do not amend the public contract, and CP-0020 must not invent regexes or opaque-token heuristics for them.

## Resolution

1. Stop: keep PR #194 and CP-0055 environment exchange paused at this boundary until the Owner decides the encoding.
2. Add one explicit R2-E3 rule through the pending spec change and implement it in both PRs:
   - Option A: nullable absence (`host_version: null`, `usd_cap: null`).
   - Option B: status strings (`host_version: unknown`, `usd_cap: none`).
   - Option C: required nullable absence for `host_version` and an explicit `none` status for `usd_cap`.
3. Keep every other environment field and type unchanged, and add paired CP-0020/CP-0055 fixtures for both defaults.
4. Define the exact identifier, reference, enum, path or bounded-string format for every other persisted R2-D13 field; then remove any temporary recorder grammar not named by that decision.

## Completeness checklist

- [x] Quotes the conflicting CP-0055 R2-E3, R2-E6 and R2-E7 rules.
- [x] Names the stop signal and exact review, revisions and payload evidence.
- [x] Names the Owner as the lowest level that can resolve the shared contract.
- [x] Lists `stop` as the first option.
