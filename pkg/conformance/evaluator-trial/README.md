# Evaluator Trial · Alpha.1 gate consistency

Independent evaluator consistency fixtures for [plan.md §4](../../../tenet/specs/plan.md#4-validation-and-acceptance), [CP-0050](../../../tenet/specs/plan/alpha.1.md#L32-L40), [K §2 line 54](../../../tenet/specs/tech-spec/kernel.md#2-evaluation-inputs-and-evidence), and [ALG-07](../../../tenet/specs/tech-spec/algorithms.md#alg-07).

See [evaluator-trial-runbook.md](../../../tenet/packets/CP-0069-alpha1-contracts-blessed/evaluator-trial-runbook.md) for the isolated dual-session procedure and RFC 8785 scoring commands.

## Cases (2 histories)

| Case | Kind | Spec line exercised | Expected output |
|---|---|---|---|
| [history.yaml](history.yaml) | trial | [plan.md §4](../../../tenet/specs/plan.md#4-validation-and-acceptance), [K §2 lines 50, 54](../../../tenet/specs/tech-spec/kernel.md#2-evaluation-inputs-and-evidence), [ALG-07 lines 133–157](../../../tenet/specs/tech-spec/algorithms.md#alg-07) · Ordered 6-evaluation gate trial covering waiver scope mismatch, deadline equality expiration, policy change, and fresh evidence (`L-0043` `OD-3`). | [expected.json](expected.json) |
| [evaluator-trial-revise-decision-and-conflict](evaluator-trial-revise-decision-and-conflict/history.yaml) | extension | [K §2 line 54](../../../tenet/specs/tech-spec/kernel.md#2-evaluation-inputs-and-evidence), [ALG-07 lines 140, 146](../../../tenet/specs/tech-spec/algorithms.md#alg-07) · Covers the remaining machine actions in `K §2`: missing approval (`owner/request-decision`), failed check with `rounds_remaining > 0` (`builder/revise`), open conflict (`owner/resolve`), and resolution (`advance`). | [expected.json](evaluator-trial-revise-decision-and-conflict/expected.json) |
