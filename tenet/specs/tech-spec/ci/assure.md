---
tenet:
  spec: 1
  doc: tech-spec
  level: L2
  version: "0.12"
  owner: ved
sections:
  assure:
    state: draft
    digest: null
    flags: []
---
## Assure

**Proposed: this page awaits the Owner's approval (CP-0047).** It is part of [ci.md §6](../ci.md#6-decisions-and-proof).

The `assure` decisions in the existing proof-strength table retain their strengths. For every approval or waiver used on a change, resolve the approving owner and all of that owner's configured forge accounts. None may be the pull-request author, a committer of the tested change, or a listed bot. Unknown authorship or eligibility counts as no approval. This applies to native reviews, replies, and signed answers alike. Retain the evidence of separation at decision time; use current eligibility when deciding whether a standing approval can authorize new work.

Ratification is two valid `person-present` `amend-vision` approvals of the exact current vision-byte digest, bound to distinct requests and created on different UTC dates, counting the forge's own server-set creation time of each approval, which the approver cannot set. The same eligible owner may give both. A changed digest starts again. Request IDs and the forge's creation dates, not an asserted signing date, establish the two approvals. A late, out-of-order or repeated delivery does not change an approval's date.

Require `holdout: {mode: external, check: <pinned-check>, app: <forge App ID>}`. The Owner declares in the protected policy that the builder cannot read the check's source or cases; the record says declared, not proven. The recorder needs a signed observation for that check, its target policy, and the tested revision: the external check completed successfully, with `isolation: "declared"`, its check run ID and the ID of the App that made it. The result counts only from the App named by `holdout.app`, which is never the forge's own Actions app. Neither an in-repository check nor an `external` declaration alone satisfies this prerequisite. The recorder fails an `assure` evaluation when the observation is absent, stale for the tested revision or policy, or unverifiable. Tenet does not read the external cases or create a new network path to them.

**Solo owner:** may ratify twice on separate UTC dates and approve eligible work opened and committed by someone else or a separate bot identity. Cannot approve or waive their own authored/committed change, use their bot identity to count as an approver, or satisfy a separately configured two-person count alone. Arrange an eligible independent approver or use a lower level; do not silently downgrade an evaluation.
