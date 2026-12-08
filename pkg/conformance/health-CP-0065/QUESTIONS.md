# CP-0065 Owner questions

1. What exact committed source owns the old occurrence map: `health-input.json`, an evidence ref, or the health bundle?
2. Which report and scope digests bind the base occurrence map to `base_commit`, `tested_commit`, and `check`?
3. What exact diagnostic code should be used when old evidence is absent or points at a wrong base?
4. How are one-to-one matches represented for duplicate `fp_key` values at the same or different locations?
5. Should `old` and `new` hunk maps include exact `old_start`, `old_end`, `new_start`, `new_end`, `symbol`, and `snippet_hash`, or is the stub's narrower set sufficient?
6. Before CP-0061/CP-0064 exist, how should paired hunk evidence reject matrix or protected-supervision uncertainty rather than pass it?
