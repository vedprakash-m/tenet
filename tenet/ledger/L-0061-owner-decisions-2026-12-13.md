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

2. **Quick pull-request work mutation.** For quick work addressed by `pr-<n>`, every work command refuses locally except `record --run`, `status`, `next` and `inspect`. The refusal uses `TN-USAGE-WORK` and points to the pull request. PR [#210](https://github.com/vedprakash-m/tenet/pull/210) records the Owner's option (a) decision and the independent review: [Owner decision comment](https://github.com/vedprakash-m/tenet/pull/210#issuecomment-7680077148); [reviewer comment](https://github.com/vedprakash-m/tenet/pull/210#issuecomment-7678101622).

3. **Step-result specification.** PR [#209](https://github.com/vedprakash-m/tenet/pull/209) merges the AG §5 step-result clarification. Proposed events may be full event records or partial `{type, data}` proposals within the settled event types, and Tenet constructs and validates the canonical full event before journal or append. The independent review records the decision as approved: [review comment](https://github.com/vedprakash-m/tenet/pull/209#issuecomment-7677527044).

4. **0.4.0 release proof posture.** 0.4.0 ships with the real-sandbox careful-lane proof recorded as pending, as 0.3.0 handled the same class of observation under L-0058 D2. All other 0.4.0 gates remain unchanged. PR [#189](https://github.com/vedprakash-m/tenet/pull/189) records the pending real-sandbox and host proof: [comment 7666492882](https://github.com/vedprakash-m/tenet/pull/189#issuecomment-7666492882). PR [#190](https://github.com/vedprakash-m/tenet/pull/190) records the qualifying-host proof as pending: [comment 7668450254](https://github.com/vedprakash-m/tenet/pull/190#issuecomment-7668450254). PR [#193](https://github.com/vedprakash-m/tenet/pull/193) records real runner-pair, sandbox and publication proof as remaining: [comment 7667124869](https://github.com/vedprakash-m/tenet/pull/193#issuecomment-7667124869).

## Evidence

These decisions were relayed from the Owner in chat on 2026-12-13 and are evidenced by the cited PR comments.
