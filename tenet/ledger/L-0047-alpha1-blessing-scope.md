---
id: L-0047
kind: decision
date: 2026-11-28
packet: CP-0069
title: "Before alpha.1 code, the Owner blesses only the sections its builders read"
---
# L-0047 · Before alpha.1 code, the Owner blesses only the sections its builders read

## Context

CP-0049, the first protect packet, is blocked by CP-0057: the Owner blesses every section of this repository's specifications. CP-0067 repeats the rule: no alpha.1 code is built until CP-0057 closes. On 2026-11-28 all 156 sections in 24 files were still drafts. The alpha.1 builders read only their build contract and the sections it names (AGENTS.md, "How work flows").

## Decision or event

1. **Alpha.1 code can start once the Owner has blessed the sections in [CP-0069](../packets/CP-0069-alpha1-contracts-blessed/definition.md)'s scope list:** the alpha.1 build contracts, and the specification sections they name. This replaces, for alpha.1, the CP-0067 rule that every section is blessed first.
2. **CP-0049's `blocked_by` becomes `[CP-0069]`.**
3. **CP-0057 stays open** for the remaining sections, and is still needed before 0.2.0 is announced as stable.
4. **Before blessing,** the contracts take in the CP-0067 readiness proposals under OD-1 to OD-12 ([L-0043](L-0043-owner-decisions-0.2.0.md)), and the over-budget files are trimmed. The Owner then blesses text that a builder can follow without the readiness reports.

## Evidence

The Owner's reply of 2026-11-28: "Bless only alpha.1 specs". The coordinator offered it as the faster of two options. The other option kept the full gate.

## Consequences

- If a builder needs a section outside the scope list, it stops and escalates. The Owner blesses that section, or the contract changes.
- A later edit to a blessed section shows as drift in `tenet check`, and the Owner blesses it again.
