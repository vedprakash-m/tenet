---
id: L-0060
kind: decision
date: 2026-12-12
packet: null
title: "Owner decisions of 2026-12-12: override path, rc.4, sandbox exception and CP-0020 station"
---
# L-0060 · Owner decisions on 2026-12-12

## Context

On 2026-12-12 Ved approved decisions that settle the override release path, the rc.4 tag, one sandbox exception and the CP-0020 station set.

## Decision

The Owner decides:

1. **Override path B.** The live override moves from 0.3.0 to 0.3.1, and PR #200 and PR #204 become 0.3.1 work. This changes part of L-0059 item 5. The recorded replay still counts as the 0.3.0 proof for an unobservable decision.
2. **rc.4 tag.** The candidate is tagged as `v0.3.0-rc.4` from PR #198 after independent review, at commit `f87eaf1`.
3. **Sandbox-only bootstrap exception.** One one-time sandbox exception approves tenet-sandbox#57, which pins the default branch to rc.4 and was merged at `3a0df96` despite the expected Tenet failure on protected files. The exception does not carry over to other pull requests.
4. **CP-0020 station.** CP-0020 may add `define` to the station list in `kit/schemas/packet.json`, matching `tenet/specs/tech-spec.md:203`.
5. **Sandbox public key.** On the Owner's instruction, the Captain committed the sandbox-2026-12 Ed25519 public key at `.tenet/keys/sandbox-2026-12.pub` on tenet-sandbox main (commit `f92d5fd`). It was copied from the key already published in the sandbox README. This carries out L-0059 item 3, which said Ved would commit it.

## Evidence

Ved approved these decisions on 2026-12-12.
