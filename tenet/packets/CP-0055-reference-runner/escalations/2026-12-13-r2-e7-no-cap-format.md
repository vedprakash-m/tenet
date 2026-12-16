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
- Recording `null`, omitting `usd_cap`, or introducing values such as `none` would each have invented a representation absent from the cited specification without an Owner decision.

## Resolution

**Superseded stop:** the earlier stop before accepting or recording runs with an unset cap no longer applies.

The Owner ratified the CP-0020 recorder escalation resolution: an absent `usd_cap` is persisted as `null`, and an unavailable `host_version` is persisted as `"unknown"`. This follows the recorder boundary in [CP-0020's run-record settlement](../../CP-0020-host-bindings/decisions-proposed.md#r2-d13-next-and-record---run): only fixed recorder facts are persisted, while richer host evidence remains local. The same representation is consistent with [tech-spec/agents.md:282-283](../../specs/tech-spec/agents.md#L282-L283): `run.started`/`run.ended` carry the runner's recorder usage and cost status, not an adapter transcript or richer host-local evidence.

CP-0055 keeps `usd_cap: null` and `host_version: "unknown"` in its producer and tests. The packet remains `blocked_by: CP-0020`; do not move it until CP-0020 closes.

## Completeness checklist

- [x] Quotes exact conflicting specification lines with their IDs (`R2-E3`, `R2-E7`)
- [x] Names the stop signal and evidence (unset `limits.usd_per_step` has no defined stored representation)
- [x] Names the lowest level (`L2`) that can resolve it
- [x] Marks the earlier stop as superseded
- [x] Records the Owner-ratified absent and unavailable values
- [x] Cites the CP-0020 recorder escalation and `tech-spec/agents.md:282-283`
