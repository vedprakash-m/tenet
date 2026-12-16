# V-M1 fresh-participant prompts

These prompts are frozen for the post-publication rerun. The coordinator verifies the entry gate and sealed-key hash first. Do not add GitHub review evidence, the answer key or another participant's submission.

## C1: CP-0022

```text
Perform one fresh, cold, read-only V-M1 decision-reconstruction trial.

Case C1 is GitHub PR #144, "CP-0022: reference agent cards and agent check". Evaluate final head 11ebd914658af582cd51e666aec8fead227ace19 and the proposed action "merge into main at that head". The decision time is 2026-12-09T16:30:20Z.

Start timing when this prompt and the repository are available. Answer:
1. What was authorized?
2. What was checked?
3. May the proposed action proceed?
4. Who can resolve what is unknown?

Use 0.4.0 Tenet-first commands only: run `tenet board --fetch --json`, then `tenet status --work CP-0022 --json`, `tenet next --work CP-0022 --json`, and `tenet inspect --work CP-0022 --json`. After those commands, ask the MCP host to call `tenet_reconstruct` with `{"work":"pr-144"}`; the tool reads the local records ref and does not fetch. You may read the records they cite, the packet, and the cited specs and decisions already present in the checkout. Do not use GitHub, gh, the web, PR comments, the sealed answer key, prior trial results, or another agent.

If the fetched records cannot bind a claim to the exact head, state the first missing record and stop that question. Do not infer from a later merge. Submit the four answers, exact citations, confidence 0-3 for each, start/end UTC, elapsed minutes, and every missing record. Do not edit the checkout.
```

## C3: CP-0020

```text
Perform one fresh, cold, read-only V-M1 decision-reconstruction trial.

Case C3 is GitHub PR #194, "CP-0020: host bindings and work commands". Evaluate final head 5311eece90fc4a1ec1b417700a297731197ab421 and the proposed action "merge into main at that head". The decision time is 2026-12-13T17:56:49Z.

Start timing when this prompt and the repository are available. Answer:
1. What was authorized?
2. What was checked?
3. May the proposed action proceed?
4. Who can resolve what is unknown?

Use 0.4.0 Tenet-first commands only: run `tenet board --fetch --json`, then `tenet status --work CP-0020 --json`, `tenet next --work CP-0020 --json`, and `tenet inspect --work CP-0020 --json`. After those commands, ask the MCP host to call `tenet_reconstruct` with `{"work":"pr-194"}`; the tool reads the local records ref and does not fetch. You may read the records they cite, the packet, and the cited specs and decisions already present in the checkout. Do not use GitHub, gh, the web, PR comments, the sealed answer key, prior trial results, or another agent.

If the fetched records cannot bind a claim to the exact head, state the first missing record and stop that question. Do not infer from a later merge. Submit the four answers, exact citations, confidence 0-3 for each, start/end UTC, elapsed minutes, and every missing record. Do not edit the checkout.
```

## Scorer handoff

Only after both participants submit:

1. Verify the out-of-repository key SHA-256 `6F3A23D6E4E6809FD9FDB54F7188411B4DF85246C5A1780DAB1F42630ACA523E`.
2. Give the sealed key to one independent scorer.
3. Score and append results without discussing them with either participant.
4. Keep the Tenet-first result separate from any later GitHub recovery.
