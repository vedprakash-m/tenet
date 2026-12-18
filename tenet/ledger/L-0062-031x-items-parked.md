---
id: L-0062
kind: decision
date: 2026-12-16
packet: null
title: "Former 0.3.1 observations are parked until a user needs them"
---
# L-0062 · Former 0.3.1 observations are parked

## Context

L-0058 D2 moved six observations out of 0.3.0 and named 0.3.1 as their later evidence point: live override, live decision replay, the second-identity fork, branch protection with `neutral` and `failure`, public Sigstore, and merge-queue observations.

Those observations require a live environment or identities that are no longer part of the current release plan. The 0.3.1 release itself is therefore not scheduled.

## Decision

The Owner decides on 2026-12-16:

1. **Live override** is parked. It returns only when a user needs a live override observation.
2. **Live decision replay** is parked. Recorded replay remains the available replay evidence, and live replay returns only when a user needs it.
3. **The second-identity fork** is parked. No second account is required for current or scheduled work.
4. **Branch protection observations** are parked. No branch-protection release gate is scheduled.
5. **Public Sigstore** is parked. The public signing service is not a current release requirement.
6. **Merge-queue observations** are parked. No merge-queue release is planned.

No release is planned for these six items. They do not block 0.4.0 or later releases until a user asks for the corresponding live evidence.

The 0.3.1 plan document remains historical. It describes work that is no longer scheduled, and [plan.md](../specs/plan.md) no longer names 0.3.1 as a required release for these items.

## Evidence

This decision was made on 2026-12-16 and is relayed by the Owner through the Captain. It changes the parking stated in [L-0058](L-0058-ship-030-defer-second-identity.md), [L-0060](L-0060-owner-decisions-2026-12-12.md), and the former 0.3.1 release plan.
