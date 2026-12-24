---
id: L-0066
kind: decision
date: 2026-12-24
packet: null
title: "Owner decision of 2026-12-24: the recorder may read two more things (R-080)"
---
# L-0066 · Two more readings for the recorder

## Context

`assure` and area readiness (L-0065, points 1 and 4) each need a signed result that nothing in Tenet wrote. Writing them means that the recorder reads two more things from the forge, which R-080 did not list.

## Decision

At about 14:30 on 2026-12-24 the Owner approved both readings and this sentence in R-080:

> For `assure`, the recorder also reads the pinned external check's result on the tested commit; for readiness, it reads the completed test runs on the default branch.

1. **Hidden tests:** the result counts only when it comes from the forge App whose ID is pinned in the protected `tenet.yaml` (new optional setting `holdout.app`), and never from the forge's own Actions app. That the builder cannot read the cases is the Owner's declaration; the record says "declared", not "proven".
2. **Run history:** start, end and result of the completed test runs, failures included. Nothing is claimed about the machines. The time limit applies to the whole run.

No new permission or key. Projects that use neither feature see no difference.

Not decided here: the tag and publishing.

## Evidence

The Owner answered "approved" in chat; it is recorded here as relayed by the coordinating session.
