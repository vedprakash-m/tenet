---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: "Ved"}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Escalation: check immediately after init in an existing repository

> Work item: `CP-0013` · Stop signal: change needs a specification decision · Lowest level that can decide: Owner

## What was attempted

On main `54a44f0`, an existing repository with one commit ran
`tenet init --yes --offline`, then `tenet check`. `init` completed and printed
`Next: tenet onboard drafts your specifications.` `check` exited 1 with five
`TN-SCHEMA` errors for the absent default ladder documents.

The pre-onboarding journey leaves those documents absent by design. A
decision-neutral failing test is retained on
`tenet/fix-init-check-before-onboard`; it proves that the current output says
missing onboarding files are malformed.

## Where it rubs

- R-020 requires `tenet init` to explain the next step in an existing
  repository.
- Tech spec onboarding §2 says `init` in an existing repository offers
  onboarding, but only an empty repository seeds `tenet/intent.md`.
- The default policy names five specification documents, while check's
  structural contract currently treats a configured document that is absent as
  `TN-SCHEMA`.
- The specifications do not say whether absent documents are an error before
  onboarding, which first valid state `check` should recognize, or what the
  next-step message should be.

## Resolution

Stop: do not implement a behavior or weaken the failing test until the Owner
selects an option.

Choose one line:

| Option | Spec impact | User-visible output | Tradeoff |
|---|---|---|---|
| **A: one onboarding diagnostic (recommended)** | Add a named pre-onboarding state to onboarding §2, `check` output, and the message catalog. Keep the five-file ladder and structural failures after onboarding. | One diagnostic, for example `TN-ONBOARD-REQUIRED · Run tenet onboard to draft the configured specifications.` Exit 1, because the governed specification is not ready. | Smallest behavior change; distinguishes lifecycle from corruption; requires one new code and message contract. |
| B: skip unreached ladder files | Define `check` discovery to use only documents that onboarding has produced, plus a separate onboarding-state summary. Keep structural failures for any document once present. | `Check: 0 errors · ...` or an advisory plus `Next: tenet onboard`; exit 0 before onboarding. | Preserves check availability in setup workflows, but a green result could look as if an absent governed ladder was checked. |
| C: seed the five-document stubs | Change onboarding §2 and install behavior so existing-repository `init` writes all default documents or a governed one-file stub, then record every write in the manifest. | `check` reports zero findings if the generated stubs are structurally valid; the user edits seeded content after init. | Removes the gap without a new check state, but broadens init into specification drafting and changes installed-file ownership/removal behavior. |

**Recommendation: A.** It preserves the current install boundary, explains the
next action in the output users just requested, and does not turn missing
specifications into either a false green check or unwanted generated content.

## Completeness checklist

- [x] Quotes the specification conflict with the affected requirements and
  onboarding section.
- [x] Names the stop signal and evidence.
- [x] Names the Owner as the lowest level that can resolve it.
- [x] Lists `stop` before the implementation options.
