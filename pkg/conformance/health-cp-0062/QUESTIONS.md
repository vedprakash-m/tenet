# CP-0062 Owner questions

1. What exact file and ref paths hold the monotonic baseline, signed snapshot, and predecessor chain for CAS recovery?
2. Which actor or decision authorizes a `reset_seq` bump and a change-policy reset?
3. When two signed orphans exist for one `main_commit`, is recovery explicitly ambiguous until an Owner decision, or does a deterministic predecessor choose the winner?
4. Which fields belong to `health_basis_digest` beyond limits and expiries, and is `predecessor_sha256` included in that digest?
5. What exact diagnostic codes and retry state are required for stale CAS, missing reset epoch, sibling-key expansion, and signed-orphan ambiguity?
