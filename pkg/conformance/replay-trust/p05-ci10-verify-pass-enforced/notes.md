# p05 notes

This case exercises the D3 rule recorded in [L-0056 D3 / PR #148](https://github.com/vedprakash-m/tenet/pull/148): `enforced*` requires both an `observed_at` trust observation and the evaluation instant used to judge freshness.

[Evidence §4](../../../tenet/specs/tech-spec/evidence.md#4-trust-observations-and-guarantee-levels) says `enforced*` counts while the latest applicable observation is under 7 days old and otherwise counts as detected. This fixture supplies both times and is fresh, so it remains `enforced*`.
