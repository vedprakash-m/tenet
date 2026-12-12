# CP-0055 log

- 2026-11-23 Split from CP-0020 in [specs/plan.md](../../specs/plan.md) v0.12 ([L-0026](../../ledger/L-0026-a-minimal-reference-runner.md)).
- 2026-11-23 Plan v0.14 ([L-0029](../../ledger/L-0029-two-tracks-no-calendar-waits.md)): dependencies updated for the two-track plan.
- 2026-12-11 Owner exception: CP-0055 starts before CP-0020 closes. Build on `mai/cp-0055-build` from `main`, use the approved #152 settlement, and keep `workNext` and `recordRun` behind a thin pinned interface with a contract fake. The installed CLI on this baseline has no `move` command, so the Owner's pre-CLI append path records this move; re-run it with `tenet move` when CP-0020 provides that command.
- 2026-12-11 CP-0020 builder handoff: re-check the runner's `runner/src/core-api.ts` parameter names, return shapes, and diagnostic handling against the merged `workNext` and `recordRun` exports.
- 2026-12-12 `npm test -- test/runner` passed on Windows: 11 cases cover command and named-adapter selection, run-record retry, takeover, stop identity, host output, and the packed core/runner pair. The real-sandbox observation remains pending for the Owner.
- 2026-12-12 CP-0020 merge re-check list:
  - `runner/src/core-api.ts`: every wrapper's `{cwd, stdin, stdout, now}` object plus option names, especially `workNew` (`written`, `branch`), `workAssign`, `workResult`, `workLease`, `workEscalate`, `workNext` and `recordRun`.
  - `runner/src/runner.ts`: `workNext.work` input, `{records_revision, work, next_actions}` shape, card/request actions, assignment station/step/card/skill/paths, accepted-result file shape, lease fence and expiry renewal.
  - `runner/src/run-records.ts`: `recordRun.file`, typed `run.*` request keys, duplicate warning behavior, quick-change local event path, and the exact allowed `data` fields.
  - `runner/src/state.ts`: reservation path compatibility with CP-0020 `resume`, fence identity and lease-owner diagnostics.
  - `runner/src/worktrees.ts`: the committed packet test and work selector/branch resolver once work aliases and quick selectors are implemented.
  - `runner/src/cli.ts`: error precedence and standard envelope compatibility with the merged core.
- 2026-12-12 `tenet move` is now available from the parallel CP-0020 build. It was run for `CP-0055 --to build` with the Owner-exception reason and returned the idempotent `TN-WORK-DUPLICATE` warning for the existing history entry; no history text changed.
- 2026-12-12 The approval gate now releases the core lease and marks an intentional stop resumable. A real Git and local bare-remote loop passed for the development-only `command` adapter and Copilot CLI 1.0.126 on Windows. The named host candidate qualification, transcript digests and remaining public-host gaps are recorded in `evidence/`. The runner now normalizes local and remote branch aliases before deduplication and turns Copilot modified paths into verified `path@sha256:<digest>` output receipts.
- 2026-12-12 Review hardening: the runner keeps coordinator and host identities separate, stops and confirms the originally fingerprinted descendant set, hashes every accepted output, refuses any other host mutation including `tenet/**`, and commits only hash-accepted outputs plus exact core-created packet paths.
