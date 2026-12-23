---
packet: CP-0073
version: 1
---
# CP-0073 · Unsigned outcomes for careful changes

> The Owner approved the rules on 2026-12-23. The rules are in [CI: verified outcomes](../../specs/tech-spec/ci/verified-outcomes.md#verified-outcomes). This file is the build contract.

## Why

The recorder closes merged quick changes, but it has no committed accepted judge result or link between a closing evaluation and the tests pinned for a careful packet. The announcement gate needs a way to count an unsigned careful outcome with those checks recorded.

## Build contract

1. *Needs.* CI verified outcomes and the policy test and recorder jobs, the event and board contracts, the approved definition and pinned tests in the agents spec, and the replay rules.
2. *Owns.* The typed accepted-result event and its write and replay in the packet, careful evidence selection on the merge tree, the recorder's careful outcome and board projection, the board, announcement gate and focused tests. Change `kit/schemas/event.json` for the role and close payloads, `kit/schemas/step-result.json` for a typed judge `x-judge: {judged_commit, judged_tree, verdict, findings}` extension with findings `{code, message, blocking}`, and `kit/schemas/board.json` for careful rows and disclosures. Regenerate the corresponding TypeScript types. Reuse the existing criteria, decision, pin and proof-card formats. Refresh the specification section digest through the approved spec flow. Keep the quick outcome, local `tenet close`, and V-H1 rules.
3. *Exports.* Extend the outcome derivation to take the replayed merge packet and its approval, pin, accepted results and case matches. Extend outcome projection to return careful rows with the existing board shape. Use the existing recorder entry point and one records transaction per pull request.
4. *Behavior.* Use the careful conditions and record shapes in the specification. Read base policy and immutable Git blobs. Reuse the shared forge decision and default-branch test evidence. Local result acceptance writes the three role records. The recorder binds them to the tested merge and records the pin and cases it used.
5. *Edge cases.* Cover no packet, two packets, an imported packet, ambiguous event history, an unknown or tied approval time, an applicable disagreement, a withdrawal before or after merge, a new approval with an old pin, an empty or subset pin, an inconclusive or wrong-tree baseline, changed tests, a missed pinned case even with green quick checks, reused cards or assignments, a write-enabled card, self-acceptance and shared actors, a newer rejecting judge, altered findings, and mismatched or unreadable judge inputs or tree, missing reports, unavailable inputs, reruns and records push retries. Cover an identical judged tree through squash or rebase, allowing only the selected judge receipt to be added.
6. *Out of scope.* Deep changes, signed outcomes, personal attestation, credential separation, a protected dispatcher, new workflow permissions, and historical backfill.
7. *Fixtures.* Add committed record and merge-tree fixtures to the focused outcome tests. Use independent review fixtures for ambiguous approval, missing pinned cases and reused roles.
8. *Proving.* Run the focused accepted-result and outcome tests one file at a time. Show one real careful merge in the announcement gate as unsigned and verify the same row is excluded from V-H1.

## Acceptance

- **AC-1** A single merged native careful packet that satisfies the quick and careful claims produces one unsigned `integrated` row with a closing evaluation bound to the pin and its passing cases.
- **AC-2** An approval mismatch, missing or stale pin, missing baseline failure, unmatched pinned case, or missing or non-accepting latest judge yields no verified count.
- **AC-3** The recorder requires pairwise distinct recorded cards and assignments for the three roles and never describes these records as proof of identity or independent execution.
- **AC-4** Unavailable evaluation can be retried and a replay or records push retry creates no second outcome.
- **AC-5** Readers label the row unsigned and disclose self-acceptance, shared roles and the local baseline when recorded. The announcement gate may count the row as careful. V-H1 never counts it. Existing quick outcomes and strict policy requirements are preserved.
