# CP-0029 preflight

Basis: `origin/main` at `392f722` and the merged CP-0020 decisions in
[CP-0020 D8-D9 and R2-D9](../CP-0020-host-bindings/decisions-proposed.md#r2-d9-decisions-and-escalation).
The [0.1.x plan row](../../specs/plan/0.1.x.md) asks CP-0029 to cover
delegation with expiry and escalation. CP-0020 already implements the escalation
half, but it does not add delegated decision rights.

## What CP-0020 already covers

| Area | CP-0020 coverage | Boundary for CP-0029 |
|---|---|---|
| Escalation request | `tenet escalate` writes the escalation report first, then blocks the work and appends one `decision.requested` with stop, resume and revise options. The key is `(work, station, triggering gate)` or a manual ULID. | Keep this request shape and idempotency stable. CP-0029 should add authority delegation, not a second escalation record. See [R2-D9](../CP-0020-host-bindings/decisions-proposed.md#r2-d9-decisions-and-escalation) and [R-036](../../specs/prd.md). |
| Stop threshold | CP-0020 counts distinct blocking evaluations, ignores advisory refusals for the threshold, and opens one escalation at the configured third failure. | CP-0029 can reuse the threshold and report pipeline. It still needs to define which delegated actor may answer the resulting request. |
| Local decisions | `decide` accepts only an explicit local-proof request or a permitted below-`verify` Owner self-acceptance. `resolve` never decides locally and always asks the forge. | CP-0029 must place delegated rights ahead of the current Owner-only check without weakening proof strength, request binding, self-review or forge-only rules. See [R2-D9](../CP-0020-host-bindings/decisions-proposed.md#r2-d9-decisions-and-escalation) and [CI §6](../../specs/tech-spec/ci.md#6-decisions-and-proof). |
| Expiry validation | Requests can carry `expires` or `expires_at`; CP-0020 validates the timestamp and refuses an expired request. | That is request expiry, not delegation expiry. CP-0029 needs a separate as-of rule for a grant, its right and its delegation chain. |
| Recovery and status | `resume` completes a half-written escalation from its report, and projections route open escalation requests to `decide`. | Keep replay and projection recovery deterministic when a grant expires or is revoked between request and answer. |
| Primitive shape | `decision.json` admits `kind: delegate` plus optional `scope`, `expiry` and `reason`. | The schema shape is only the carrier. It does not define what a delegation targets, who may issue it, or what a consumer must count. See [decision schema](../../../kit/schemas/decision.json) and [tech spec §3](../../specs/tech-spec.md#3-the-seven-primitives). |

## Gaps CP-0029 must settle

1. **Grant and target.** Define whether `target` names a decision name, role,
   claim, work item, station, lane, area or path set. `scope` is presently
   unconstrained, so CP-0029 needs a versioned scope shape and a canonical
   intersection rule.
2. **Issuance and chaining.** State which roles can issue, re-delegate, narrow
   or revoke a grant; whether transitive grants are allowed; and whether the
   proof must name every link in the chain. Prevent an agent from renewing or
   widening its own authority.
3. **Time.** Define inclusive/exclusive expiry, clock source, late-arrival
   behavior and treatment of an answer recorded after the grant expired. Expiry
   must be evaluated at the authoritative decision time, not at display time.
4. **Binding.** Bind a grant to a policy or trust revision and to the
   delegated actor's identity and keys. Define how revocation, key revocation
   and policy tightening interact with an already-present request or answer.
5. **Precedence.** Specify the reducer rule when several grants, denials or
   owner rights overlap. An expired or narrower grant must not leave a broader
   permission in force through an older event.
6. **Quick and forge work.** CP-0020 deliberately refuses local quick-work
   decisions and resolver writes. CP-0029 must preserve that boundary unless the
   packet explicitly receives authority for a forge-presence change.
7. **Command and diagnostics.** The plan names `delegate` but not its operands,
   output, exit mapping, idempotency key or read-only projections. Decide
   whether delegation is a command, a decision event input, or both, and name
   the error for expired, revoked, unissued or cyclic grants.

## Risks

- A missing `as_of` rule can make replay depend on when it was viewed.
- An unconstrained scope can turn one grant into repository-wide authority.
- A delegation chain can hide self-approval or let a revoked intermediate
  remain effective.
- Reusing request expiry for grant expiry can erase the distinction between
  "may ask now" and "may answer now."
- A stale projection can still present an actor as eligible after expiry,
  causing a second, late refusal at `decide`.
- Escalation reports carry policy and conflict detail; delegation evidence must
  preserve the same stable IDs and reasons without becoming a second store of
  authority.

## Preflight outcome

CP-0029 should treat CP-0020's escalation storage, threshold key, request
shape, recovery and forge-refusal behavior as settled. Its proving should add a
paired positive and negative grant fixture for each relevant decision kind,
including just-before/at/after expiry, path and actor narrowing, revocation,
key change, duplicate redelivery and one cyclic chain. The smallest proving
fact is the plan row's promise: an expired delegation no longer counts.

