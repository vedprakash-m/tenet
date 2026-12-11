# CP-0046 rc.2 sandbox evidence

**0.3.0 gate status: not yet demonstrated on rc.2.** The [tag source](https://github.com/vedprakash-m/tenet/pull/177) is awaiting CI and independent review. The sandbox must install registry-published rc.2 before any replay can count here.

The expected outcomes are for level `verify` under [CI §10](../../specs/tech-spec/ci.md#10-outcomes). L-0058 D1 requires an end-to-end private Ed25519 run with a retained record and a verify-level failure when a required control is unavailable. L-0058 D2 defers the CP-0019 live approval replay, second-identity fork, branch protection, Sigstore, and merge-queue observations.

| CI §10 outcome | Expected at verify | Actual on rc.2 | Run | Receipt verified |
| --- | --- | --- | --- | --- |
| No or empty acceptance | Failure except `explore`. Card says “no acceptance items”. | Pending | — | Pending |
| Malformed acceptance | Failure with the parse finding. | Pending | — | Pending |
| Missing, malformed or zero-case report | Failure. Items are not run and the card says “not checked”. | Pending | — | Pending |
| Only skipped cases | Failure. The item is skipped. | Pending | — | Pending |
| Coverage unconfirmed | Failure for the item. Card says “coverage not confirmed”. | Pending | — | Pending |
| Nonzero exit with passing report | Failure. The item keeps its test result and the card says the check failed after its tests passed. | Pending | — | Pending |
| CI unavailable, check timeout or bundle refused | Failure with “not checked” and the specific reason. | Pending | — | Pending |
| Signature or key unavailable | Failure with “unsigned”. No signed receipt. | Pending | — | Pending |
| Records not kept | Failure with “results not kept”. | Pending | — | Pending |
| Policy or kit fails to load | Failure with the load or fallback reason. | Pending | — | Pending |
| Review or decision unobservable | Ask for the decision again. Card says “decision needed”. | Pending | — | Pending |
| Optional or inapplicable health input missing | Advisory “unknown” or “not-applicable”. An enforced health failure fails the check. | Pending | — | Pending |
| Enforced rule refuses | Failure with “blocked”. | Pending | — | Pending |
| Otherwise | Success with the result. | Pending | — | Pending |
| Allowed waiver | Record `accepted-without-verification`. | Pending | — | Pending |
| Stale listed delivery | One `TN-RECORD-STALE-DELIVERY` warning. Neutral CLI result, no forge check and no write. | Pending | — | Pending |
