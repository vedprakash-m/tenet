---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: "Ved"}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Escalation: R2-E7 does not define the no-cap `usd_cap` value

> Work item: `CP-0055` · Stop signal: `conflicting requirements` · Lowest level that can decide: `L2`

## What was attempted

- CP-0055 emits `run.started.data.environment` as required by R2-E3.
- The implementation currently has to choose a stored `usd_cap` value when `limits.usd_per_step` is absent.
- The available R2-E7 text defines only the two-cap-present states `declared` and `unenforced`; it does not define the no-cap representation.

## Where it rubs

- CP-0055 R2-E3 §1: `run.started` stores `environment` including `usd_cap`.
- CP-0055 R2-E7 §5: "A cap is passed only to a host that accepts one (Claude Code `--max-budget-usd`, recorded as `usd_cap: declared`). For any other adapter, a set `usd_per_step` refuses with `TN-RUNNER-CONFIG` unless `allow_unenforced_usd: true`, and then `run.started` records `usd_cap: unenforced`."
- The Owner's field-format direction: when the specification gives no stored-field format, escalate rather than invent one.
- Recording `null`, omitting `usd_cap`, or introducing values such as `none` would each invent a representation absent from the cited specification.

## Resolution

1. Stop: keep CP-0055 blocked before accepting or recording further runs whose `usd_cap` is unset.
2. Decide and specify the exact no-cap representation and its type in R2-E7, including whether it is an enum member, reference, or absence.
3. After that decision is recorded, update the CP-0055 producer and wire conformance checks to the settled form.

## Completeness checklist

- [x] Quotes exact conflicting specification lines with their IDs (`R2-E3`, `R2-E7`)
- [x] Names the stop signal and evidence (unset `limits.usd_per_step` has no defined stored representation)
- [x] Names the lowest level (`L2`) that can resolve it
- [x] Lists `stop` as the first option
