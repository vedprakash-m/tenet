---
id: L-0060
kind: decision
date: 2026-12-12
packet: null
title: "0.3.0 follows Path B and defers live override"
---

# L-0060 · 0.3.0 release path

## Decision

1. Ved chose Path B. Live CI override moves to 0.3.1, starting with the [contract proposal](https://github.com/vedprakash-m/tenet/pull/200) and [draft implementation](https://github.com/vedprakash-m/tenet/pull/204). This amends only the live-override requirement in [L-0059 item 5](L-0059-owner-decisions-2026-12-11.md). The recorded unobservable-decision replay remains the 0.3.0 proof. Required-check failure stays in force.
2. The Owner approved a one-time sandbox-only exception for the rc.4 pin in [sandbox #57](https://github.com/vedprakash-m/tenet-sandbox/pull/57). It merged at `3a0df967312323ab182fec765b1d5d743fde1656` with the protected-path failure preserved. Normal merge rules apply to every other sandbox PR.
3. The Captain tags `v0.3.0` at the exact reviewed [release source](https://github.com/vedprakash-m/tenet/pull/161). The starter's final registry integrity comes from the Linux tarball of that tag's release workflow. The Owner's s13 exception for final 0.3.0 applies only to the same three starter SHA-256 values in `04-onboard-inventory.json`.

## Evidence

The Owner's instructions for the release confirmed Path B, the scoped sandbox pin exception and the final artifact sequence. [CP-0046 evidence #199](https://github.com/vedprakash-m/tenet/pull/199) records the rc.4 replay and the sandbox pin.
