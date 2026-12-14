---
id: L-0061
kind: decision
date: 2026-12-13
packet: null
title: "Owner decisions of 2026-12-13: runner environment, quick PR work, step-result spec and 0.4.0 proof"
---
# L-0061 · Owner decisions on 2026-12-13

## Context

The 2026-12-13 decisions settle CP-0020 work-command and runner environment encoding, quick pull-request work mutation, the step-result specification and the 0.4.0 proof posture. The runner environment decision itself was made on 2026-12-12 and posted by the Owner on 2026-12-13.

## Decision

The Owner decides:

1. **Runner environment encoding (2026-12-12 decision, posted 2026-12-13).** In CP-0020 and CP-0055, `usd_cap` is `null` when no per-step USD cap is configured, and `host_version` is the string `"unknown"` for every adapter when the host cannot report a version. PR [#194](https://github.com/vedprakash-m/tenet/pull/194) records both values in the Owner decision: [comment 7668438645](https://github.com/vedprakash-m/tenet/pull/194#issuecomment-7668438645).

2. **Quick pull-request work mutation.** For quick work addressed by `pr-<n>`, every work command refuses locally except `record --run`, `status`, `next` and `inspect`. The refusal uses `TN-USAGE-WORK` and points to the pull request. PR [#210](https://github.com/vedprakash-m/tenet/pull/210) records the Owner's option (a) decision and the independent review: [Owner decision comment](https://github.com/vedprakash-m/tenet/pull/210#issuecomment-7680077148); [merged-head review](https://github.com/vedprakash-m/tenet/pull/210#issuecomment-7680550992); [reviewer comment](https://github.com/vedprakash-m/tenet/pull/210#issuecomment-7678101622).

3. **Step-result specification.** PR [#209](https://github.com/vedprakash-m/tenet/pull/209) replaces [#208](https://github.com/vedprakash-m/tenet/pull/208) with the identical AG §5 step-result paragraph: proposed events may be full event records or partial `{type, data}` proposals within the settled event types, and Tenet constructs and validates the canonical full event before journal or append. The Owner approved [#208](https://github.com/vedprakash-m/tenet/pull/208) in [issuecomment-7676739767](https://github.com/vedprakash-m/tenet/pull/208#issuecomment-7676739767). PR [#209](https://github.com/vedprakash-m/tenet/pull/209) carries the byte-identical approved paragraph, and the independent review confirms the replacement: [review comment](https://github.com/vedprakash-m/tenet/pull/209#issuecomment-7677527044).

4. **0.4.0 release proof posture.** 0.4.0 ships with the live careful-lane proof in CP-0055, CP-0013 and CP-0024 Proving recorded as **pending real-sandbox observation**. The pending proof is the public-sandbox replay, with a `bots[]` identity and hosts run by the Owner. It covers the live careful-lane proof across CP-0055, CP-0013 and CP-0024 Proving. The real-sandbox evidence is therefore the outstanding proof, as 0.3.0 handled the same class of observation under L-0058 D2. All other 0.4.0 gates remain unchanged.

   The gates that still apply are: three-platform tests with the fake host for CP-0055 and dependent proofs; packing both the core and runner tarballs and running the matching-pair checks; registry digest verification and starter pins; and resolving stable schema IDs. The release notes and release record must state plainly that the live proof is pending and must not claim it as observed or passed.

   The Owner decision is cited by the actual decision comments: PR [#193](https://github.com/vedprakash-m/tenet/pull/193) [comment 7683180938](https://github.com/vedprakash-m/tenet/pull/193#issuecomment-7683180938); PR [#189](https://github.com/vedprakash-m/tenet/pull/189) [comment 7683181320](https://github.com/vedprakash-m/tenet/pull/189#issuecomment-7683181320); PR [#190](https://github.com/vedprakash-m/tenet/pull/190) [comment 7683181690](https://github.com/vedprakash-m/tenet/pull/190#issuecomment-7683181690).

## Evidence

These decisions were relayed from the Owner in chat on 2026-12-13 and are evidenced by the cited PR comments. The runner environment encoding decision was made on 2026-12-12 and posted in PR #194 on 2026-12-13.
