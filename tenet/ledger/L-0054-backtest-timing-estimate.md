---
id: L-0054
kind: decision
date: 2026-12-02
packet: CP-0050
title: "The two blocked backtest PRs are timed by Owner estimate at 10 minutes each"
---
# L-0054 · Backtest timing by Owner estimate

## Context

The 0.2.0 backtest replayed the frozen 100-PR cohort (L-0051, L-0052). The gate passed 98 pull requests with no finding, so they cost 0 active minutes (L-0051 B-5). It refused 2: `microsoft/BotFramework-WebChat#5863` (a false block, from a typo fix in two test titles and their expected value) and `#5825` (a warranted block, from three deleted spec files). Under the CP-0016 method the Owner times the cases that need a person.

The time threshold is a mean under 2 active minutes per pull request. With 98 zeros, the two blocked cases would have to take 200 minutes together to fail it.

## Decision

The Owner records 10 active minutes for each of the two blocked pull requests as an estimate, not a stopwatch measurement. The manifest therefore covers all 100 cases: 1 false block per 100 and a mean of 0.2 active minutes per pull request, both under the CP-0050 thresholds. The false-block count and the 98 zero-minute cases are measured; only these two figures are estimated.

The release notes and the gate audit say that the two timings are estimates. A later measured timing replaces them only if it would change a result.

## Evidence

The Owner chose this on 2026-12-02 rather than time the two pull requests with a stopwatch, because no plausible handling time changes the outcome. Adjudications: Gemini as operator, checked independently by Flash, which agreed with both.
