---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: "Ved"}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Escalation: Encode absent CP-0055 run environment values

> Work item: `CP-0020 / pr-194` · Stop signal: `conflicting requirements` · Resolved by: `Owner`

## What was attempted

- PR #194 at `68337163630c11f590578e3eb99d59c27ee7779f` implements the six R2-E3 environment keys and validates the documented status and version values.
- MAI-2's independent review reproduced two real CP-0055 requests that CP-0020 could not interpret before the Owner decision: no USD cap sends `usd_cap: null`, and a command or versionless adapter needed an explicit host-version encoding.
- CP-0055 at `77bc671af08fb281acd9e3b551cb53e725ad89c7` still emits those nullable values from `runner/src/runner.ts`.

## Where it rubs

- CP-0055 R2-E3 says `run.started` carries `environment (adapter, host version, platform, tested, allow_untested, usd_cap)`, but does not define the representation when the cap or host version is absent.
- CP-0055 R2-E6 says an adapter version with no `MAJOR.MINOR.PATCH` match is `unknown`, while the runner currently emits `null`.
- CP-0055 R2-E7 says an enforced cap records `usd_cap: declared` and an unenforced cap records `usd_cap: unenforced`, while the runner currently emits `null` when no cap is configured.
- CP-0020's R2-D13 recorder could not safely choose or normalize one of these encodings without adding semantics absent from the shared specification.
- R2-D13 also leaves exact persisted formats unspecified for `run_id`, the actor chain's card entry, `recovery_action`, subrun `step`, cost `unit` and cost `basis`. The runner's runtime choices do not amend the public contract, and CP-0020 must not invent regexes or opaque-token heuristics for them.

## Resolution

The Owner resolved PR #189 review discussion 7668438909:

1. Use `usd_cap: null` when no cap is configured; retain `declared` and `unenforced` for configured caps.
2. Use `host_version: "unknown"` for every adapter, including `command`, when no version is available. Do not persist `null`.
3. Persist `run_id` and actor-chain `card` as 1-256 character ASCII identifiers matching `[A-Za-z0-9](?:[A-Za-z0-9_.:@/+-]{0,255})`.
4. Persist `recovery_action` as 1-256 Unicode code points with no C0, DEL or C1 control codes.
5. Keep R-107 secret-marker refusal and the recorder's other fixed field rules.
6. Continue to refuse the still-unsettled `cost.unit` when non-null, every `cost.basis`, and every non-empty subrun summary. `cost.unit: null` and `subrun_summaries: []` remain representable.
7. Implement the settled decisions in the L2 runner contract and CP-0020 recorder with paired tests; MAI-2 applies the matching encoding on PR #189.

## Completeness checklist

- [x] Quotes the conflicting CP-0055 R2-E3, R2-E6 and R2-E7 rules.
- [x] Names the stop signal and exact review, revisions and payload evidence.
- [x] Names the Owner as the lowest level that can resolve the shared contract.
- [x] Records the Owner's exact decision and the formats that replace the temporary recorder heuristics.
