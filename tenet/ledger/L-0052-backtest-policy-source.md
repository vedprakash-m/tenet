---
id: L-0052
kind: decision
date: 2026-11-29
packet: CP-0050
title: "Backtest target policy comes from the protect column of tech-spec §6.1"
---
# L-0052 · Backtest policy source

## Context

L-0051 B-2 named "the standard pack at `protect` level defaults, as shipped in the 0.2.0 kit" as the 0.2.0 backtest's target policy. When the cohort was frozen ([PR #120](https://github.com/vedprakash-m/tenet/pull/120)), the kit on `main` had no pack named `standard`, only `kit/packs/minimal`. The operator therefore took the rule modes and protected paths from the `protect` column of [tech-spec.md §6.1](../specs/tech-spec.md#61-tenetyaml-governance-plane) and recorded them in `pkg/evals/backtest/cohort-2026-11-29/policy.yaml`.

## Decision

The 0.2.0 backtest's target policy is the `protect` column of the rule registry in tech-spec.md §6.1, with `standard: "~0.2"`, as frozen in `pkg/evals/backtest/cohort-2026-11-29/policy.yaml`. That replaces the words "the standard pack … as shipped in the 0.2.0 kit" in L-0051 B-2, and the rest of L-0051 stands. If the released 0.2.0 kit's defaults differ from the frozen file, the replay stops for the Owner.

Only `tests-not-weakened` and `protected-surfaces` have inputs in this history. A passing result covers those two rules, and the release notes say so.

## Evidence

The Owner's intent was the `protect` defaults, as recorded in L-0051. The coordinator wrote that "the standard pack" was a wording error, and the frozen policy file shows what the operator actually used.
