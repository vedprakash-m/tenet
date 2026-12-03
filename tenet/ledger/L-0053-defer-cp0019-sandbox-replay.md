---
id: L-0053
kind: decision
date: 2026-12-02
packet: CP-0019
title: "The CP-0019 live sandbox replay moves to 0.2.1; 0.2.0 ships without it"
---
# L-0053 · CP-0019 sandbox replay deferred to 0.2.1

## Context

CP-0019's Proving step in [plan/alpha.1.md](../specs/plan/alpha.1.md#cp-0019) has two parts. `npm test -- test/verify/decisions` checks the decision projections, and a live replay in `tenet-sandbox` covers native approval, reply approval, stale edit, ambiguous reply, ready, draft and close, keeping the observed payloads, trusted-token evidence, decision records, check conclusions and redelivery results.

The first part is met on `main` at `3040081` (35 of 35 tests; CI green on Linux, macOS and Windows), as recorded in the [0.2.0 release gate audit](../packets/CP-0069-alpha1-contracts-blessed/release-gates-0.2.0.md). The live replay needs a second GitHub identity, because an approval must come from someone other than the author, and that identity does not exist yet.

## Decision

The Owner releases npm 0.2.0 without the CP-0019 live sandbox replay. The replay becomes a required gate of 0.2.1, under the same Proving text, and CP-0019 stays open until it passes. Every other alpha.1 gate still applies to 0.2.0, including the fixed-cohort backtest (L-0051, L-0052).

The 0.2.0 release notes say that decision capture is proven against recorded fixtures and the independent decision cases, not yet against a live forge.

## Evidence

The Owner decided this on 2026-12-02 when asked whether to set up the second identity that day or defer the replay. The local projections and the independent `pkg/conformance/decisions/` cases pass on all three platforms.
