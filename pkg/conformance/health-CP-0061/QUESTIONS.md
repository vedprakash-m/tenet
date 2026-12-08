# CP-0061 Owner questions

1. Which exact fields are required in `checks.<name>.matrix.shards[]`: `job`, `index`, `scope_globs`, and `required`?
2. What exact diagnostic names and JSON shapes must distinguish missing, unknown, swapped-scope, overlapping-selector, and conflicting-payload failures?
3. How are non-additive scalar kinds handled in `matrix-distinct`: refuse them, use a declared reducer, or mark them unknown?
4. When one shard reports SARIF and another reports a native health report, can they compose, or must every shard use the same format?
5. What is the canonical cycle witness when one cross-shard SCC has multiple shortest cycles?
