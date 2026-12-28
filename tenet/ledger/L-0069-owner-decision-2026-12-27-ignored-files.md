---
id: L-0069
kind: decision
date: 2026-12-27
packet: null
title: "Owner decisions of 2026-12-27: ignored files an agent leaves behind, one message and one label"
---
# L-0069 · Ignored files an agent leaves behind, one message and one label

## Context

The runner refused an agent's step when the step left any file outside its results, also when Git ignores that file. An agent that builds a project leaves such files, for example in `dist/`, so ordinary work was refused. The rule exists so that nothing unseen can influence a later step.

## Decision

On 2026-12-27 the Owner answered "Approve all three" for release in 0.4.8:

1. After each agent step the runner deletes new, untracked files that the project's own `.gitignore` covers, and continues. Still refused: extra files that Git does not ignore; changes to ignored files that were there before the step; ignored files the agent hands in as its result; files hidden by an ignore rule that the agent added or changed. The test "runner refuses ignored host changes outside accepted outputs" expected a refusal; it now checks that the file is gone, and new tests cover each refusal.
2. `TN-POLICY-SCHEMA` says "tenet.yaml is not valid: {detail}." with the fix "Fix or remove that field. An older version of Tenet refuses fields that a newer one added."
3. The label "Proposed, needs Owner approval." is removed from the two sentences that describe `TN-RECORD-STALE-DELIVERY` as a warning (tech-spec/ci.md and tech-spec/contracts.md).

Not decided here: checksums, the tag and publishing.

## Evidence

The Owner gave the answer in chat; it is recorded here as relayed by the coordinating session.
