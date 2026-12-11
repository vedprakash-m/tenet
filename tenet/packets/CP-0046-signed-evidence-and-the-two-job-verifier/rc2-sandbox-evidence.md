# CP-0046 rc.2 sandbox evidence

**0.3.0 gate status: unmet.** The [reviewed candidate](https://github.com/vedprakash-m/tenet/pull/177) published to npm `next` in the [tagged release run](https://github.com/vedprakash-m/tenet/actions/runs/48737873429). [Sandbox upgrade #21](https://github.com/vedprakash-m/tenet-sandbox/pull/21) pins the published artifact. Its producer passed and the target branch's rc.1 recorder failed over write retention, so the upgrade is open and default-branch replay is blocked. The isolated rc.2 fixtures target the published pin on the upgrade branch.

The expected outcomes are for level `verify` under [CI §10](../../specs/tech-spec/ci.md#10-outcomes). L-0058 D1 requires an end-to-end private Ed25519 run with a retained record and a verify-level failure when a required control is unavailable. L-0058 D2 defers the CP-0019 live approval replay, second-identity fork, branch protection, Sigstore, and merge-queue observations.

| CI §10 outcome | Expected at verify | Actual on rc.2 | Run | Receipt verified |
| --- | --- | --- | --- | --- |
| No or empty acceptance | Failure except `explore`. Card says “no acceptance items”. | Pending | — | Pending |
| Malformed acceptance | Failure with the parse finding. | Pending | — | Pending |
| Missing, malformed or zero-case report | Failure. Items are not run and the card says “not checked”. | Missing report, isolated rc.2. Card says `not checked: test report missing`, AB-90 not run. Tenet failure and `wrote: true`. Malformed and zero-case variants await rc.2 replay. | [#23 recorder 48739139720](https://github.com/vedprakash-m/tenet-sandbox/actions/runs/48739139720) and [check](https://github.com/vedprakash-m/tenet-sandbox/runs/149826925829) | No. An Ed25519 receipt with key ID `sandbox-2026-12` is stored. Public key verification is pending. |
| Only skipped cases | Failure. The item is skipped. | Pending | — | Pending |
| Coverage unconfirmed | Failure for the item. Card says “coverage not confirmed”. | Pending | — | Pending |
| Nonzero exit with passing report | Failure. The item keeps its test result and the card says the check failed after its tests passed. | Pending | — | Pending |
| CI unavailable, check timeout or bundle refused | Failure with “not checked” and the specific reason. | Live timeout running against the isolated rc.2 base. The other variants await rc.2 replay. | [#24 producer 48739179894](https://github.com/vedprakash-m/tenet-sandbox/actions/runs/48739179894) | Pending |
| Signature or key unavailable | Failure with “unsigned”. No signed receipt. | Pending | — | Pending |
| Records not kept | Failure with “results not kept”. | Pending | — | Pending |
| Policy or kit fails to load | Failure with the load or fallback reason. | Pending | — | Pending |
| Review or decision unobservable | Ask for the decision again. Card says “decision needed”. | Pending | — | Pending |
| Optional or inapplicable health input missing | Advisory “unknown” or “not-applicable”. An enforced health failure fails the check. | Pending | — | Pending |
| Enforced rule refuses | Failure with “blocked”. | Pending | — | Pending |
| Otherwise | Success with the result. | Isolated rc.2 clean control passed all four tests and reported no protected change or weakening. The recorder still returned failure and `wrote: true`. The card lists the `citations-valid` advisory mode cap as a reason that would have blocked. | [#22 recorder 48739143686](https://github.com/vedprakash-m/tenet-sandbox/actions/runs/48739143686) and [check](https://github.com/vedprakash-m/tenet-sandbox/runs/149826911977) | No. An Ed25519 receipt with key ID `sandbox-2026-12` is stored. Public key verification is pending. |
| Allowed waiver | Record `accepted-without-verification`. | Pending | — | Pending |
| Stale listed delivery | One `TN-RECORD-STALE-DELIVERY` warning. Neutral CLI result, no forge check and no write. | The installed rc.2 replay resolved the real PR with a moved head. It returned the named warning, `evaluation_id: null`, `conclusion: neutral` and `wrote: false`. A read-only token sufficed. | [#25 replay 48739226659](https://github.com/vedprakash-m/tenet-sandbox/actions/runs/48739226659) | No receipt expected. |

The stored rc.2 receipts are `fe4e9aad3146f33e-48739092971-1.json` for the clean control and `89c54e40bde00d65-48739096206-1.json` for the missing-report fixture. Both name `sandbox-2026-12` and contain a failure conclusion. The evidence ref advanced from `fa449447382bd2a9ebaab56c6113cac82af6e5a2` to `56a380cbbd3846938f23b53669cfb50026385a43`.

[Tenet fix PR #182](https://github.com/vedprakash-m/tenet/pull/182) has a signed recorder regression for the clean-control failure and preserves failures from actual citation findings. The published rc.2 is the version represented in this table.
