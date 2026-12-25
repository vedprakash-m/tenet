---
id: L-0065
kind: decision
date: 2026-12-24
packet: null
title: "Owner decisions of 2026-12-24 for the final 0.4.x release: nine choices"
---
# L-0065 · Nine Owner decisions for the final 0.4.x release

## Context

The remaining parts of 0.4.x left nine choices for the Owner. The Owner wants to start Torus on a final 0.4.x version with no development work pending.

## Decision

At about 14:15 on 2026-12-24 the Owner answered "Approve all nine":

1. **`assure`:** two approvals on different dates by the same owner are enough; a signed result from hidden tests kept outside the repository is required; nobody approves their own change.
2. **Review threads** are dropped from the plan, because the forge has its own setting.
3. **Sending work to agents automatically** moves to 0.6.0.
4. **Requests:** each gets its own record. An area is ready after two successful runs in seven days, five good runs in a row and healthy code. Tenet only reports it.
5. **Check categories:** six standard ones, plus a project's own that begin with `x-`. Mutation results never block a merge.
6. **Independent reader:** six corrected specification sentences; the reader may use the specifications that Part I refers to; the two Git-call counters of `events/p10` do not apply to it.
7. **Verifier start:** a runner command starts it; its report changes nothing by itself.
8. **Verifier card:** the new text is adopted.
9. **Checksums:** three in `s13-ux-walkthrough-new`: `.gitattributes`, `.gitignore` and `AGENTS.md`.

Not decided here: the tag and publishing, and any protected wording from parts that were unfinished at that time.

## Evidence

The Owner gave the answer in chat; it is recorded here as relayed by the coordinating session. Verifier card trials, each with two fresh sessions of one model and 23 cases: the old text got 14 and 15 right; a first new text got 22 and 23 but the sessions differed on one; the adopted text got 23 and 23 on unseen cases. The pass mark did not change.
