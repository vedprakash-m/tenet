---
id: L-0048
kind: decision
date: 2026-11-28
packet: CP-0069
title: "Owner answers on alpha.1 gate, flow, and backtest formulas"
---
# L-0048 · Alpha.1 formula answers

## Context

Track 1 asked for decisions on the remaining formula and wire details in the Part A contracts. [PR #92](https://github.com/vedprakash-m/tenet/pull/92)

## Decision

| ID | Owner answer |
|---|---|
| Q-1 | In ALG-07 row 8, `TN-GATE-APPROVE-NOT-EVIDENCE` replaces `TN-GATE-CLAIM` for the affected claim. |
| Q-2 | Count each work item at its first verified endpoint and use its lane then. Lead time starts at creation. The weekly rate is the 30-day count divided by 30/7 and rounded to one decimal. |
| Q-3 | Decision wait runs from the first presentation to the first accepted answer. |
| Q-4 | Use one comparable mean and return `{value, unit, status, source, sample_size}`. Use `estimated` if any included cost is estimated and `unavailable` when the costs cannot be compared. |
| Q-5 | Use the latest in-window adjudication per verified work item. Count the adjudicated work in `sample_size`. |
| Q-6 | Autonomous work has agents in all five roles (selection, authorship, review, authorization, and release). It has no human edit. Exclude work with incomplete attribution from the sample. |
| Q-7 | The R-082 timing harness uses nearest-rank p95. |
| Q-8 | Keep the existing backtest manifest shape and reject incomplete coverage. |
| Friction floor | Keep the minimum sample of 20 changes or 10 findings, as confirmed by Track 2. |

## Evidence

On 2026-11-28 the Owner replied “Accept all” to the eight recommendations and Track 2’s friction floor, relayed to this pull request by the coordinator session. The decisions above are those recommendations. [Questions and recommendations](https://github.com/vedprakash-m/tenet/pull/92)
