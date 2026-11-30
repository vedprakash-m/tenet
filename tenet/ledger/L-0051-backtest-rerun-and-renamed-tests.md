---
id: L-0051
kind: decision
date: 2026-11-29
packet: CP-0050
title: "Backtest rerun on a fresh cohort, a frozen target policy, and renamed tests"
---
# L-0051 · Backtest rerun and renamed tests

## Context

An independent session replayed the L-0033 cohort with the alpha.1 gate ([PR #114](https://github.com/vedprakash-m/tenet/pull/114)). No target policy had been frozen with that cohort, and neither source repository had a Tenet policy, so no case was assessable. An exploratory replay at the `protect` defaults blocked 9 tenet-copilot pull requests, all on `tests-not-weakened`. The session judged 7 of them false blocks: the tests were renamed or rewritten with their checks kept. That policy was chosen after seeing the data, so the run cannot count toward the alpha.1 threshold.

## Decision

| ID | Decision |
|---|---|
| B-1 | A test renamed in the same file with its assertion lines kept is not weakening. ALG-09 gains the `tests-renamed` note in [evidence.md §5](../specs/tech-spec/evidence.md#5-weakening-alg-09). A rename that drops an assertion line is still `removed-tests`. |
| B-2 | The 0.2.0 backtest's target policy is the standard pack at `protect` level defaults ([tech-spec.md §6.1](../specs/tech-spec.md#61-tenetyaml-governance-plane)), as shipped in the 0.2.0 kit. It is frozen with the cohort, before any replay. |
| B-3 | The 2026-11-29 replay in PR #114 is a disclosed pilot. Its results are not alpha.1 evidence. |
| B-4 | The 0.2.0 cohort is redrawn from pull requests no session has seen. It takes 100 pull requests from `microsoft/BotFramework-WebChat`, using L-0033's eligibility and window, and excludes every pull request in the 2026-11-23 cohort and its reserves. They are ranked by `sha256("tenet-backtest-2026-11-29:" + number)` ascending, and the first 100 that pass eligibility are taken. All tenet-copilot pull requests have been seen, so none are included. The cohort is frozen in `pkg/evals/backtest/` before any replay. |
| B-5 | Timing follows CP-0016's method. A replay that shows no Tenet-specific prompt or finding is a candidate measured zero, which the Owner confirms. The Owner times every pull request that needs a person's action. |

## Evidence

The Owner's reply on 2026-11-29 was "Yes, both". It answered whether a test renamed with its checks intact counts as not weakened, and whether to rerun on a fresh, unseen cohort.

## Consequences

- `kernel.md` §4 now requires the target policy to be frozen with the cohort. `plan.md` cites this entry for the cohort.
- ALG-09's new note needs code and paired conformance cases before the rerun.
