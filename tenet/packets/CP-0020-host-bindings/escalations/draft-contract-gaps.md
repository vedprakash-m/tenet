---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {state: draft, digest: null, flags: []}
  where-it-rubs: {state: draft, digest: null, flags: []}
  resolution: {state: draft, digest: null, flags: []}
  completeness-checklist: {state: draft, digest: null, flags: []}
---
# CP-0020 draft contract decisions still needed

> Work item CP-0020 · Stop signal conflicting or incomplete interfaces · Lowest level Owner

## What was attempted

The builder used the Revision 2 recommendations in [#151 at `6bb55908272a8b0231c37b7ffd62268ff14a763d`](https://github.com/vedprakash-m/tenet/blob/6bb55908272a8b0231c37b7ffd62268ff14a763d/tenet/packets/CP-0020-host-bindings/decisions-proposed.md) on top of CP-0022. The branch ships the local work, binding and loop portions that can be implemented without manufacturing authority, result provenance or proof. The following decisions prevent dispatch of the complete flow in plan 0.1.0 CP-0020.

## Where it rubs

- **D3 diagnostic registry.** R2-D3 adds eight `TN-WORK-*` codes and a specific `TN-USAGE-WORK` template to the protected C §13 and messages §2 tables. The unmodified tests require all emitted codes to resolve and the registry to exactly match messages §2. Until #151 supplies the spec rows, the branch formats the draft codes in one local table. Register the draft templates centrally and remove the local table when the changes land.
- **D4 architecture and proving.** R2-D4 introduces `src/work/` and `src/bindings/`. The stack base's tech spec §1 excludes these edges and `test/architecture.test.ts` hard-codes both the table and import rules. The unmodified proof reports `src/commands/build.ts may not import ../work/diagnostics.js`. Land the D4 architecture text with its corresponding enforcing test-map update when the Owner approves it.
- **D5 custom work prefix.** The existing `specs.id_prefix` names requirements. Native work and event schemas permit CP aliases. The branch uses the draft's default CP prefix. A configurable prefix for work needs a policy field and compatible record schemas.
- **D6 assignment and result.** AG §5 and `kit/schemas/step-assignment.json` require `budget_tokens` and `deadline`. R2-D6 does not specify their trusted sources or the lookup of mandatory `intake`, `assignment` and `findings` artifacts. It also says proposed events supply only `type` and `data`, whereas `step-result.json` requires full `event.json` records, including `id`, `prev` and `work`. Choose the revised wire shape and the gate basis for accepting those effects. Specify how a crashed writer's exclusive `lock` is recovered without stealing a live lock. Until then the CLI cannot create or accept assignments, and `resume` exposes acceptance journals without publishing them.
- **D1 tested receipt.** R2-D1 requires the newest accepted result's `{id, digest}` in the work card. R2-D6 names files and a digest journal. The released result has no ID, and the draft does not define the accepted-result receipt with its commit association. Specify that wire record so `verify --local --work` can reject dirty or stale inputs and write the exact card. The shipped bare `verify --local` still works.
- **D7 baseline and proof.** R2-D5 deletes creation intent after publishing the work. R2-D7 needs the original base after that deletion. Specify where the base remains pinned and the accepted independent baseline run's record carrying each mapped case, its known-bad failure ID and the tested artifacts. Those facts cannot be inferred from the builder's working tree or the CI card. `record --pin-tests` and dispatch with mandatory pins stay open.
- **D12 criteria handoff.** The new loops carry `criteria`. The recorder's existing `DecisionRequest` pins a subject and evaluation. Specify the approved receipt fields and canonical digest of the definition/criteria pair, and how the judge assignment obtains that receipt, before crediting the criteria as an approved input.
- **D2 and D9 decision authority.** D2 retains local `close` as sole closure writer. The proposed `close-work` decision has no CI §6 row and the current recorder has no accepted handoff for it. D9 needs the below-verify Owner's identity binding and exact supported self-acceptance rights before recording a local answer. The branch refuses authority-dependent closes and unproven decisions. `resolve` records only a request. Define how the recorder presents a packet-local request and ties the verified reply to that exact conflict set.
- **D11 manifest and skill overrides.** Manifest `blocks` records the prior block and the marker. Existing-file blocks without a `created` digest carry no last-installed digest. Approve the expected-byte or digest source for rebuilding changed existing blocks while detecting a hand edit. The command refuses an ambiguous overwrite. TS §10 names pinned skills, but the current checker has no rule result to validate an override. `skill list` displays overrides without admitting them for dispatch.
- **D13 CI card and metadata.** R2-D13 requires `card.conclusion`. `src/verify/records.ts` stores the card separately from the conclusion, and `proof-card.json` lacks that field. Specify the signed or trusted conclusion locator and the packet-to-PR association. `next` waits when it cannot bind these facts. The typed run writer rejects transcript fields and recognizes sensitive metadata keys. A field-by-field allowlist is still needed for structured environment and subrun data if those strings are to cross the runner boundary.

## Resolution

1. Stop dispatch of a full CP-0020 flow at the unresolved interfaces above. Keep the packet open.
2. Agree on the exact wire shapes, authority sources and D4 test update in the relevant spec or an approved decision record.
3. Finish the held commands and rerun all packet proving cases and the full suite. Recheck the signed interfaces after CP-0046.

## Completeness checklist

- [x] Names the conflicting spec sections and draft decisions.
- [x] Identifies the missing fixtures and the enforced architecture boundary.
- [x] Names the Owner as the lowest level that can settle the wire or authority.
- [x] Lists stop first.
