---
id: L-0055
kind: decision
date: 2026-12-07
packet: CP-0042
title: "After 0.2.0: alpha.2 starts now, code health and the reference agents build alongside it, and the docs PR joins CP-0069"
---
# L-0055 · Parallel build after 0.2.0

## Context

npm 0.2.0 shipped the alpha.1 packets on 2026-12-03 (tag `v0.2.0` on `2f85734`). Two things on record would serialize the work that remains before 0.1.0:

- CP-0042's `packet.yaml` lists `blocked_by: [CP-0008, CP-0019]`, and CP-0019 stays open until its live sandbox replay passes (L-0053). That replay needs a second GitHub identity, which does not exist yet. CP-0042's build contract in [plan/alpha.2.md](../specs/plan/alpha.2.md) needs only "Alpha.1", which has shipped.
- CP-0039 was marked active and ready for a builder on 2026-11-24 (L-0039), and its independent cases are in `pkg/conformance/health`. Its `packet.yaml` still lists `blocked_by: [CP-0024]`.

CP-0022 in [plan/0.1.0.md](../specs/plan/0.1.0.md) needs alpha.2, but most of its cards, skills and criteria rest on schemas that already exist (CP-0004, CP-0049). Draft PR #113 updates `docs/` for 0.2.0 without an assigned packet.

## Decision

The Owner decides:

1. **D1 · CP-0042 starts now.** Its build does not wait for CP-0019 to close. CP-0019's live sandbox replay remains a gate for the 0.2.1 release (L-0053) and becomes a gate for the alpha.2 release as well. CP-0042 is complete only when its own Proving step passes.
2. **D2 · CP-0039 is built now,** alongside alpha.2, and ships in the alpha.2 release or the first release after it is ready. Its `blocked_by: [CP-0024]` is lifted. Follow-on packets that rely on alpha.2 signing (CP-0063, CP-0064) still wait for CP-0046.
3. **D3 · CP-0022 may start before alpha.2 is released.** Wherever a card or skill depends on an alpha.2 interface, the builder writes against the contract text and lists that point for a recheck after CP-0046 merges. CP-0022 closes only after that recheck. CP-0020 may start in the same way once CP-0022's interfaces are merged.
4. **D4 · Draft PR #113 (0.2.0 documentation) is assigned to CP-0069.**

Every other gate stands: each packet's Proving step, three-platform CI, an independent review of the exact head, and the Owner's approval to merge. Real-sandbox observations that need a second identity stay open until they are made.

## Evidence

The Owner approved D1 to D4 on 2026-12-07, when asked how to make the fastest progress toward 0.1.0 after 0.2.0. The Owner's own actions remain: creating the second GitHub identity (the 0.2.1 replay, CP-0046's real-sandbox paths, CP-0040's fork step and CP-0021's branch-protection check) and deciding how CP-0001's state is recorded.
