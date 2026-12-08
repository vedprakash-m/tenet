# n07 notes

This case is the missing-time follow-on required by [L-0056 D3](../../../tenet/ledger/L-0056-alpha2-owner-decisions.md): `enforced*` requires `observed_at` plus an evaluation instant (`as_of`).

[Evidence §4](../../../tenet/specs/tech-spec/evidence.md#4-trust-observations-and-guarantee-levels) says a fresh observation under 7 days is needed for `enforced*`; without `observed_at`, age cannot be established and the guarantee must not be `enforced*`. The input sets `stale: false`, but `stale` is an output derivation rather than a caller-authoritative input here: because the time is missing, the fixture must derive `stale: true` and `detected`.
