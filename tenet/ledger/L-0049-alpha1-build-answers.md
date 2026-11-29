---
id: L-0049
kind: decision
date: 2026-11-29
packet: CP-0069
title: "Owner answers during the alpha.1 draft builds"
---
# L-0049 · Alpha.1 build answers

## Context

The Owner had builders start CP-0049, CP-0007, CP-0050, CP-0019 and CP-0008 as draft pull requests against the Part B and Part C contracts. Nothing merges before the CP-0069 scope blessing (L-0047) and each packet's upstream merge. The builders stopped on questions the contracts left open, and the Owner answered them on 2026-11-28 and 2026-11-29. The spec text is in [PR #98](https://github.com/vedprakash-m/tenet/pull/98) and [PR #101](https://github.com/vedprakash-m/tenet/pull/101).

## Decision

| ID | Area | Owner answer |
|---|---|---|
| A-1 | CP-0049 migration | A holding target (`blocked`, `waiting-owner`, `parked`, `active`, `cancelled` or `superseded`) in `history[0]` is an invalid creation. It returns `work: null`, no events and one `TN-SCHEMA` finding at `/history/0/to`. |
| A-2 | CP-0049 ownership | CP-0049 owns the loop graph checks behind `tenet check --pack`, in `src/specs/pack-loops.ts`, called from the pack branch of `src/specs/check.ts`. |
| A-3 | Forge event time | `at` is the forge's own time for the event, taken from the trusted payload. The non-normative GitHub mapping is `pull_request.updated_at`. |
| A-4 | Observations | Forge observations that belong to no work stream go to `observations/pr-<n>/<id>.json` on the records ref. `<id>` is the SHA-256 of the RFC 8785 recorder key. The record is `{kind: "forge-observation", schema_version: 1, data: {reason, forge}}`. Observations are not events, never enter replay, and follow proof retention. The board shows them. |
| A-5 | Equal-time conflicts | No record is rewritten. A delivery with the same `at` that contradicts a recorded event is appended with the same `prev`, so replay holds both heads as a conflict. A later-`at` forge event whose `prev` names every head closes the conflict, and so does an authorized resolve. |
| A-6 | `recordForgeEvent` result | `{recorded: true, event}` only when a work event is written. Every observation case returns `{recorded: false, reason: "stale-forge-event" \| "no-work-stream" \| "illegal-destination", observation}` and persists the observation. Checks run in this order: exact redelivery, staleness, stream, edge. |
| A-7 | Ties and legality | A contradicting equal-time sibling stays a held candidate even if it would be an illegal move. A later delivery is checked against the last unconflicted station. An illegal later destination is an observation and leaves the tie open. |
| A-8 | Replay target and authority | Mixed streams need an explicit `work` in the replay context. A single stream is inferred, and foreign events are kept so cross-work predecessors can be detected. The pinned replay context supplies eligible resolve event IDs. |
| A-9 | CP-0019 gate handoff | The caller supplies a trusted, pinned request and proof. The recorder fails closed if either is missing. |
| A-10 | CP-0019 record paths | Requests go to `decisions/requests/<request_id>.json` and presentations to `decisions/presentations/<id>.json`. Both are immutable, and presentations pin the request, work, evaluation, commit, visible source ID and presentation time. Decision observations, including not-useful replies, go to `observations/pr-<n>/<id>.json` with `kind: "decision-observation"` and follow observation retention. |
| A-11 | Decision schema | `decision.json` gains `request_id`, `evaluation_id` and `choice_id`, required where they apply, inside CP-0049. Host trust observations stay separate. |
| A-12 | Capture workflow | CP-0019 owns the no-secret capture template and its installer wiring. Every new `TN-DEC-*` code is named in contracts §13 and messages §3. |
| A-13 | Proof binding | The blessing digest and commit author, the waiver scope and expiry, and the not-useful finding bind to the presented evaluation. A reply with missing facts stays an observation. The sandbox replay needs a second forge identity, separate from the Owner, that authors pull requests. |
| A-14 | Shared release files | A standing waiver lets any packet update files that every packet must touch: `examples/starter/tenet.lock` and `.tenet/manifest.json`, `test/release/packed.test.ts`, `test/cli/packaging.test.ts`, the `src/sdk.ts` exports, the `src/cli.ts` and `src/commands/index.ts` wiring, and registry entries in `src/core/messages.ts` and messages §3 for codes the spec already names. The last pull request to merge refreshes the starter lock. |
| A-15 | Proving | Every proving suite discovers its independent case folder and runs every case in it inside `npm test`. |

## Evidence

The Owner gave these answers in the coordinator session on 2026-11-28 and 2026-11-29, replying "Yes, approve" to each recommendation. A-6 was approved as the coordinator amended it. A-10 was approved with the coordinator's change of path for decision observations. A-14 and A-15 were approved with the 2026-11-29 work queue. The builders' questions and the resulting spec text are in [PR #98](https://github.com/vedprakash-m/tenet/pull/98) and [PR #101](https://github.com/vedprakash-m/tenet/pull/101).
