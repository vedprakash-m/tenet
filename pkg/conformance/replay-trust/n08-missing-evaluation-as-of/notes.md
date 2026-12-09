# n08 notes

This case is the second half of [L-0056 D3](../../../tenet/ledger/L-0056-alpha2-owner-decisions.md): even with `observed_at` present, `enforced*` also requires an evaluation instant (`as_of`).

[Evidence §4](../../../tenet/specs/tech-spec/evidence.md#4-trust-observations-and-guarantee-levels) cannot judge the 7-day freshness window without the evaluation instant. The fixture therefore derives `stale: true` and `detected` rather than `enforced*`.
