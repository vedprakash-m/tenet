---
id: L-0063
kind: decision
date: 2026-12-22
packet: null
title: "Owner decisions of 2026-12-22: M0 gate waived, verified quick changes, schema site and CP-0014 count"
---
# L-0063 · Owner decisions on 2026-12-22

## Context

0.4.0 is published, but the records hold no verified outcome, and the specifications do not say who creates one. The M0 gate in AGENTS.md still tells agents not to start work that has already shipped.

## Decision

The Owner decides:

1. **M0 gate waived.** The AGENTS.md rule that M1 packets wait for CP-0001 is waived. This is option (B) in plan §0. It authorizes the M1 track, including the work already shipped. It does not sign the vision, ratify any document or bless any section. Those acts stay with the Owner and block no current work.
2. **Verified quick change.** A merged pull request counts as a verified quick change when it listed at least one acceptance item before merge, every item passed, and CI on the default branch is green. The existing recorder writes the outcome. A pull request with no packet counts as quick. A careful change keeps its packet, the Owner's approval of the definition and an independent judge. The Owner approves the exact specification text separately.
3. **Unsigned outcomes.** Outcomes recorded below level `verify` are unsigned. They count toward the 0.1.0 announcement gate. They do not count as V-H1's evidence that agents cannot forge.
4. **Schema site.** GitHub Pages is turned on for this repository, to publish the schemas only, at the address L-0031 chose.
5. **CP-0014 count.** CP-0014 requires five verified changes, at least two careful. Three of the five form the sequence its earlier contract described: introduce a guarantee, refactor while keeping it, then extend it across another boundary. A later trim of the contract dropped that explanation, which made the two numbers look contradictory.
6. **L-0062.** The text of [L-0062](L-0062-031x-items-parked.md) is approved as written.
7. **Stale status text.** Until the project's own status text is brought up to date, the ledger, git history and the Owner's recorded decisions win over AGENTS.md, plan §0, `tenet/now.md` and packet statuses.

## Evidence

Ved replied "Approve all" to the Captain's plan and its five recommendations on 2026-12-22. Item 7 is from the Owner's brief to the Captain on the same day.

## Consequences

- AGENTS.md, plan §0 and §1, and the CP-0014 contract are corrected to match.
- Changes merged before the outcome rule exists are not counted: their proof records hold no acceptance items.
