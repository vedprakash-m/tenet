# CP-0062 Owner questions

1. What exact file and ref paths hold the monotonic baseline, signed snapshot, and predecessor chain for CAS recovery?
2. Which actor or decision authorizes a `reset_seq` bump and a change-policy reset?
3. When two signed orphans exist for one `main_commit`, is recovery explicitly ambiguous until an Owner decision, or does a deterministic predecessor choose the winner?
4. Which fields belong to `health_basis_digest` beyond limits and expiries, and is `predecessor_sha256` included in that digest?
5. What exact diagnostic codes and retry state are required for stale CAS, missing reset epoch, sibling-key expansion, and signed-orphan ambiguity?
6. Is a same-commit retry that is policy-ineligible always holding, or can an eligible reset exception change it? This is unresolved by p10.
7. What exact predecessor validation rule distinguishes an invalid predecessor digest from a valid older tip? This is unresolved by p11.
8. How is a signed predecessor chain recovered when the records tip is newer than the candidate snapshot?
9. Which fields are included in `health_basis_digest` beyond limits and expiries?
10. Which universal `canTighten` gates are mandatory before every CAS branch?
11. How does parallel `main` tightening select the final element-wise minimum without clobbering a later `change-policy` reset?
