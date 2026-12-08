# n07 notes

This case is the missing-time follow-on required by [L-0056 D3 / PR #148](https://github.com/vedprakash-m/tenet/pull/148): `enforced*` requires `observed_at` plus an evaluation instant.

[Evidence §4](../../../tenet/specs/tech-spec/evidence.md#4-trust-observations-and-guarantee-levels) says a fresh observation under 7 days is needed for `enforced*`; without `observed_at`, age cannot be established and the guarantee must not be `enforced*`. This fixture expects `detected` and marks the trust observation stale.
