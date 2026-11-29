---
packet: CP-0071
version: 1
---
# CP-0071 · Board and check count only specification files

## Problem

`kit/templates/escalation.md` has `tenet.spec: 1` front matter so escalation reports validate with the same parser. Current discovery also treats every file with that marker as a specification. Board section counts, draft counts and related views can therefore include files under packet `escalations/`.

The Owner decided on 2026-11-28 that escalation reports keep the marker and remain validated, but are not specifications. Normal discovery excludes `doc: escalation` from the specification set used by board, card and assignment. Explicit checks still validate them as escalation reports.

## Acceptance

- **AC-1:** board, card and check counts use the same specification set, and no escalation report is in it. A synthetic test with one specification and one escalation report from the template proves the set is identical. [AC-1] [CP-0071]
- **AC-2:** escalation reports are still validated as escalation reports wherever the specification requires that today. Every existing schema, citation and structural finding is retained in a plain `tenet check` and when checking an escalation path explicitly. [AC-2] [CP-0071]
- **AC-3:** this repository's `tenet board --json` lists no path under `tenet/packets/*/escalations/`. [AC-3] [CP-0071]

## Spec basis

Contracts §3 says a marked `doc: escalation` validates with specification front matter but is excluded from the specification set. Contracts §5 uses that §3 set for `board.json.specs`.
