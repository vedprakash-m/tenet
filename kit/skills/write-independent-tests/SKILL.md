---
name: tenet-write-independent-tests
description: Write independent proving cases from an approved definition and its public interfaces.
---

# Write independent tests

1. Read only the approved definition and the public interfaces it names, never the builder's work. Use the test-writer assignment and its allowed test paths.
2. Write a failing test per acceptance item, tagged with the item ID.
3. Run the tests on the baseline and capture the expected failure or the missing tested symbol. Report a harness failure as inconclusive.
4. Hand the cases, paths, and baseline failure IDs to `record --pin-tests`.
