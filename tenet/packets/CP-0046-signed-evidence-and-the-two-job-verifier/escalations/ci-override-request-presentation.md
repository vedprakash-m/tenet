---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved-mishra}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Live override request presentation needs a transport decision

> Work item `CP-0046` · Stop signal: working connector requires a transport decision or protected permission change · Lowest level that can decide: Owner

## What was attempted

- The override draft reuses `presentGateDecision` with `GitHubForge.postDecisionRequest`. Recorder regressions confirm the handoff is invoked only after the failed result and signed evidence are kept. They prove a fake forge transport.
- The live method posts to `/issues/{number}/comments`. The [GitHub create-comment API](https://docs.github.com/en/rest/issues/comments#create-an-issue-comment) requires write access for issues or pull requests. The shipped recorder and [CI §3](../../../specs/tech-spec/ci.md#3-workflows) grant `pull-requests: read` and no issue write permission. The capture workflow already receives replies and the recorder already verifies their provenance.

## Where it rubs

- [CI §6](../../../specs/tech-spec/ci.md#6-decisions-and-proof) ties a reply to a presented evaluation. The [override proposal](https://github.com/vedprakash-m/tenet/pull/200) does not settle where the request is presented. The current comment transport cannot present it with the committed workflow permission list.
- [CI §10](../../../specs/tech-spec/ci.md#10-outcomes) and R-217 require failure for a missing required control. Whichever transport is approved must preserve that failed check and the original signed evidence. R-080 already permits recorder requests. The decision here concerns the forge surface and the scope of the workflow permission.

## Resolution

1. Keep live override and the stacked implementation draft blocked until the request transport is approved. Continue the release path that defers live override if the Owner chooses it.
2. Recommend presenting the pinned override request in the existing failed `Tenet` check summary. Retain the presented check-run ID, failed conclusion, head and evaluated request binding before accepting the Owner's captured PR comment. This uses the existing check permission. Define and independently prove comment capture and exact check binding without altering R-217 or R-080.
3. Alternatively, keep the existing request comment and approve an explicit recorder pull-request write permission in protected CI §3 and the shipped workflow. This reuses the existing comment presentation, with a broader forge permission. Prove the request and independently review the exact change before including it in a release candidate.

## Completeness checklist

- [x] Identifies the exact API and workflow permission mismatch.
- [x] States the intact failure and no-credit requirements.
- [x] Names the Owner as the lowest decision level.
- [x] Lists holding live override first.
