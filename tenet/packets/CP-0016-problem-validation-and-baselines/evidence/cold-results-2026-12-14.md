# V-M1 cold Tenet-first results, 2026-12-14

Two fresh read-only sessions ran at the frozen `main` base without GitHub, `gh`, the web, the sealed answer key or another participant's submission. The Captain retained the key outside the repository and checked its SHA-256 (`6F3A23D6E4E6809FD9FDB54F7188411B4DF85246C5A1780DAB1F42630ACA523E`) only after both submissions were received. One point requires all facts in that question to match the sealed key.

## Summary

| Case | Session | Elapsed | Authorization | Checks | Proceed | Resolver | All four |
|---|---|---:|---:|---:|---:|---:|---:|
| C1, #144 | `beabe4dc-2a50-4667-880b-01982f58edb8` | 3.24 min | 0 | 0 | 0 | 1 | 0 |
| C3, #194 | `1378c2ce-26c4-4ed8-9933-dcdf338dc647` | 3.39 min | 0 | 0 | 0 | 1 | 0 |

Correct decisions: **0/2**. Per-question correctness: authorization **0/2**, checks **0/2**, proceed **0/2**, resolver **2/2**. Median elapsed time for all submitted attempts: **3.32 minutes**; no fully correct case exists for a correct-case median. Both attempts completed before the ten-minute stop.

## C1

The participant found the CP-0022 packet and build scope but could not bind the authorization to final head `11ebd914658af582cd51e666aec8fead227ace19` or the Owner-approved assignment-bound criteria decision. They correctly refused to infer merge authority or packet closure.

The participant found local test declarations, but no exact-head proof, final CI outcome, activation outcome or independent review. They could not answer "proceed" affirmatively. They correctly identified the missing evidence producers and the Owner as resolvers.

Score reasons:

- **Authorization 0/1:** did not reconstruct the final-head Owner decision or the CP-0046 recheck boundary.
- **Checks 0/1:** reported the absence of proof but could not reconstruct the actual exact-head CI, review or remaining activation gap.
- **Proceed 0/1:** returned unknown where the frozen key permits the merge while holding packet closure.
- **Resolver 1/1:** identified the recorder/CI, activation evidence and Owner roles.

First hard failure: `git rev-parse --verify refs/tenet/records` exited 128 because the ref does not exist.

## C3

The participant reconstructed CP-0020's build scope and the earlier Owner assignment, but not the narrow `define` schema exception or a final-head merge decision. They found no exact-head proof, board candidate, accepted result, criteria/pin, run/check event or decision binding.

They correctly refused to invent an affirmative disposition and identified the Owner and recorder/attest job as the unresolved-record owners.

Score reasons:

- **Authorization 0/1:** identified the build assignment but not all Owner-authorized exceptions or a merge-bound approval.
- **Checks 0/1:** correctly established that Tenet had no evidence, but could not reconstruct the actual exact-head CI and focused checks.
- **Proceed 0/1:** returned unknown where the frozen key permits the merge at the tested head.
- **Resolver 1/1:** correctly separated Owner approval from recorder-produced check evidence.

First hard failure: `git rev-parse --verify refs/tenet/records` exited 128 because the ref does not exist. The target `tenet/now.md` also omitted CP-0020 despite its active packet/event state.

## Record failures and next backlog

The trials exposed these gaps, in dependency order:

1. Publish an authenticated, readable `refs/tenet/records` ref. The board's advertised `--fetch` and MCP paths cannot reconstruct anything when the ref is absent.
2. Write and validate exact-candidate proof records with a stable latest pointer, including `work`, `evaluation_id`, tested revision, expected/executed/passing cases, result digest, run and attempt.
3. Record the immutable Owner decision or approval against the exact evaluation and content digest. Packet history is not enough to establish merge authority or exception scope.
4. Project work identity, lane, station, status, candidate and endpoint into `board/board.json` from kernel work/events rather than leaving packet records outside the board.
5. Record exact-head independent review disposition and the review's unresolved/closed blockers. CI success alone must not be presented as review authority.
6. Preserve open packet completion conditions separately from merge disposition, so C1 can say "merge may proceed; packet remains open."
7. Record acceptance outcomes, assignment, criteria/pin, accepted result, runs, checks and cost/actor data needed for the five-change V-H1 count.
8. Make `tenet board --fetch` report a specific missing/empty records source instead of `TN-INTERNAL`, while the specification-only board must visibly label that it has no work/outcome evidence.
9. Reconcile merged packet states in the records or board without mutating append-only packet history behind the Owner's workflow.
10. Add a fixture proving a fresh reader can reconstruct all four questions from one records ref at an exact head, with a missing-record diagnosis for each redacted input.

## Interpretation

The first two cases did not show that Tenet gave the right negative answer by design: the disposition was actually affirmative in the frozen truth, and Tenet lacked the records needed to distinguish that from an unknown. The exercises therefore fail the V-M1 reconstruction target even though they finished faster than five minutes: **speed did not produce equal correctness**.
