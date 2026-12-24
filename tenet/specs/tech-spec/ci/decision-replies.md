---
tenet:
  spec: 1
  doc: tech-spec
  level: L2
  version: "0.12"
  owner: ved
sections:
  delegation:
    state: draft
    digest: null
    flags: []
  security-key-approvals:
    state: draft
    digest: null
    flags: []
---
## Delegation

**Proposed: this section awaits the Owner's approval (CP-0029).** It is part of [ci.md §6](../ci.md#6-decisions-and-proof).

On a pull request, an owner may reply `/tenet delegate <decision> <owner-id> <expiry> <work|*>` to let another owner answer one named decision, for the named work or for all work, until the expiry in UTC. The giver ends it with `/tenet revoke <id>`, using the grant's ID or the ID of the comment that made it. When it is used, `tenet.yaml` on the target branch must still have the content it had when the grant was made; other merges do not end a grant. Neither owner may be a bot, the author or a committer of that change; what cannot be read grants nothing. `delegate`, `change-policy`, `widen-permission`, `amend-vision` and `campaign-approval` can never be delegated, and a delegate cannot delegate further. The recorder, definition approvals and health waivers accept a delegated answer. A delegated stop or revise counts even when authorship is unknown.

## Security-key approvals

**Proposed: this section awaits the Owner's approval (CP-0047).** It is part of [ci.md §6](../ci.md#6-decisions-and-proof).

`tenet sign <request>` reads the recorded request and its challenge, prints the payload and has OpenSSH sign it with the decision-maker's registered security key. The reply `/tenet sign @<evaluation>` carries the signature. The recorder verifies it, uses the challenge once, and keeps payload and signature; the readers of work approvals, careful outcomes, health decisions and policy rules verify it again.

Strict separation of duties at `assure`: no author, committer or bot account of a change may approve or waive it with a signed answer, and unknown accounts do not satisfy it. A plain approval or waiver reply at `assure` does not count when the committers or bot accounts are unknown.

A vision is ratified twice when two valid, signed `amend-vision` approvals of the same digest, given to different requests, were created on different UTC dates, counting the forge's own server-set creation time of each approval, which the approver cannot set. The `assure` gate ([assure.md](assure.md)) applies this rule.

At `assure`, a project without an external holdout is refused.
