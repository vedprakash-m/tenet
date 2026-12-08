# CP-0061 Owner questions

1. Which exact fields are required in `checks.<name>.matrix.shards[]`: `job`, `index`, `scope_globs`, and `required`?
2. What exact diagnostic names and JSON shapes must distinguish missing, unknown, swapped-scope, overlapping-selector, and conflicting-payload failures?
3. How are non-additive scalar kinds handled in `matrix-distinct`: refuse them, use a declared reducer, or mark them unknown?
4. When one shard reports SARIF and another reports a native health report, can they compose, or must every shard use the same format?
5. What is the canonical cycle witness when one cross-shard SCC has multiple shortest cycles?
6. Does incremental reduction expose a separate public entry point and result shape, or must it reuse the full-reduction view? This is unresolved by the current p07 fixture.
7. Is shard arrival order part of the public result, or does the public view expose only sorted canonical findings? This is unresolved by p08.
6. How are repeated `sampled_runs` samples concatenated and deduplicated?
7. How are secondary `health_reports[]` slots ordered and matched across shards?
8. How are SARIF `runs[]` aggregated with matrix-distinct selectors?
9. What result is required for overlapping scope selectors?
10. What exact rule decides that a scalar is non-additive and cannot be sum-reduced?
