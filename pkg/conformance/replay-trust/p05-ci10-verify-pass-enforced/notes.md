# p05 notes

This case exercises the D3 rule recorded in [L-0056 D3](../../../tenet/ledger/L-0056-alpha2-owner-decisions.md): `enforced*` requires both an `observed_at` trust observation and the evaluation instant (`as_of`) used to judge freshness.

[Evidence §4](../../../tenet/specs/tech-spec/evidence.md#4-trust-observations-and-guarantee-levels) says `enforced*` counts while the latest applicable observation is under 7 days old and otherwise counts as detected. This fixture supplies both times and is fresh, so it remains `enforced*`.
