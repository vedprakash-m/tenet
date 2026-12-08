# CP-0022 activation evidence and alpha.2 recheck

## What was attempted

The four cards, two skills, judge criteria, and static `agent check` are implemented. The [build contract](../../../specs/plan/0.1.0.md) also requires five retained outcomes for each private activation suite. The batch reserves `pkg/evals/` to other work. Static validation reports the advisory ceiling and supplies no model activation evidence.

## Resolution needed

The independent activation track must supply or confirm the private suites and retain their five outcomes per suite. Until then, CP-0022's activation proving item stays open. Leave packet state as recorded.

## Recheck after CP-0046

[L-0055 D3](https://github.com/vedprakash-m/tenet/pull/135) allows CP-0022 to build early and reserves closure until the alpha.2 interfaces are confirmed. Recheck against [CP-0046's contract](../../../specs/plan/alpha.2.md) and [agents §5](../../../specs/tech-spec/agents.md#5-loops).

- **Shaper and definition approval.** Confirm the approved definition digest, target policy revision, decision identity, and proof level used to construct test-writer inputs. Check the response to an expired or superseded approval and the person-present encoding only where target policy requires it.
- **Test writer and test pins.** Confirm the accepted assignment and attempt, independent writer actor and card, approved definition digest, baseline subject, failure ID, case mapping, and content digests. Check that the baseline pin stays distinct from signed CI evidence, and recheck stale input, wrong revision, and exact retries.
- **Builder inputs and result.** Confirm the pin handoff is tied to the assignment and tested candidate. Confirm how sealed check inputs, bundle completeness, run and attempt identity, and replay verification are surfaced to the builder. Check rejection before use for partial or differently bound evidence.
- **Judge inputs and handoff.** Confirm the read-only judge receives the correct result and local advisory card by work and revision. Recheck the distinct CI card's evaluation, candidate binding, trust classification, and signed receipt path used by the Verify exit. Exercise absent, stale and superseded candidate proof, fork receipts, and retries. Retain the advisory ceiling for activation.
- **Receipt and authority schemas.** Recheck canonical `signReceipt` and `verifyReceipt` bindings, their evidence-state fields, receipt storage and trusted policy/key revision, and `recordCandidate` lookup for exact candidates. Confirm that a local card or unobserved person presence cannot fill a stronger proof requirement.
