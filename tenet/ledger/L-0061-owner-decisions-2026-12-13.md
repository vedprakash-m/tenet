---
id: L-0061
kind: decision
date: 2026-12-13
packet: null
title: "Owner decisions of 2026-12-13: runner environment, quick PR work, step-result spec and 0.4.0 proof"
---
# L-0061 · Owner decisions on 2026-12-13

## Context

On 2026-12-13 Ved approved decisions that settle CP-0020 work-command and runner environment encoding, quick pull-request work mutation, the step-result specification and the 0.4.0 proof posture.

## Decision

The Owner decides:

1. **Runner environment encoding.** In CP-0020 and CP-0055, `usd_cap` is `null` when no per-step USD cap is configured, and `host_version` is the string `"unknown"` for every adapter when the host cannot report a version. PR [#194](https://github.com/vedprakash-m/tenet/pull/194) records both values in the Owner decision: [comment 7668438645](https://github.com/vedprakash-m/tenet/pull/194#issuecomment-7668438645).

2. **Quick pull-request work mutation.** For quick work addressed by `pr-<n>`, every work command refuses locally except `record --run`, `status`, `next` and `inspect`. The refusal uses `TN-USAGE-WORK` and points to the pull request. PR [#210](https://github.com/vedprakash-m/tenet/pull/210) records the Owner's option (a) decision and the independent review: [Owner decision comment](https://github.com/vedprakash-m/tenet/pull/210#issuecomment-7680077148); [merged-head review](https://github.com/vedprakash-m/tenet/pull/210#issuecomment-7680550992); [reviewer comment](https://github.com/vedprakash-m/tenet/pull/210#issuecomment-7678101622).

3. **Step-result specification.** PR [#209](https://github.com/vedprakash-m/tenet/pull/209) merges the AG §5 step-result clarification. Proposed events may be full event records or partial `{type, data}` proposals within the settled event types, and Tenet constructs and validates the canonical full event before journal or append. The Owner approved the clarification in [issuecomment-7676739767](https://github.com/vedprakash-m/tenet/pull/208#issuecomment-7676739767), and the independent review records the decision as approved: [review comment](https://github.com/vedprakash-m/tenet/pull/209#issuecomment-7677527044).

4. **0.4.0 release proof posture.** 0.4.0 ships with the real-sandbox careful-lane proof recorded as pending, as 0.3.0 handled the same class of observation under L-0058 D2. All other 0.4.0 gates remain unchanged. The Owner decision is cited by the actual decision comments: PR [#193](https://github.com/vedprakash-m/tenet/pull/193) [comment 7683180938](https://github.com/vedprakash-m/tenet/pull/193#issuecomment-7683180938); PR [#189](https://github.com/vedprakash-m/tenet/pull/189) [comment 7683181320](https://github.com/vedprakash-m/tenet/pull/189#issuecomment-7683181320); PR [#190](https://github.com/vedprakash-m/tenet/pull/190) [comment 7683181690](https://github.com/vedprakash-m/tenet/pull/190#issuecomment-7683181690).

## Evidence

These decisions were relayed from the Owner in chat on 2026-12-13 and are evidenced by the cited PR comments.
