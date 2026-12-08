---
id: L-0057
kind: decision
date: 2026-12-08
packet: CP-0022
title: "The kit ships judge criteria as a template that each assignment fills in"
---
# L-0057 · Judge criteria ship as a template

## Context

CP-0022's contract ([plan/0.1.0.md](../specs/plan/0.1.0.md)) has the kit ship reusable criteria for the judge. The `criteria.json` schema requires `work` and `implements`, so a concrete criteria file in `kit/` names one project's work item and requirements. The first build named this repository's CP-0022 and its R-ids, which every adopting project would load. The builder escalated (`packets/CP-0022-reference-agents/escalations/activation-and-alpha2.md`).

## Decision

The Owner decides: the kit ships the criteria as a **template**. Its `work` and `implements` are placeholders the shaper fills from each assignment when it creates the work. The `criteria.json` schema is unchanged, since a filled-in record still has both fields. This repository's own filled-in copy lives in CP-0022's packet folder. A test shows that filling in the template validates against the schema.

Rejected: shipping the file only as a non-normative example, which would leave the kit with no reusable criteria, and making both fields optional, which would change the contracts for no gain.

## Evidence

The Owner chose this on 2026-12-08, after Sonnet's review of #144. The build at `a01bd0a` (#144) follows it.
