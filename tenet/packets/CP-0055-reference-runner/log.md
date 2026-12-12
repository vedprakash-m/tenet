# CP-0055 log

- 2026-11-23 Split from CP-0020 in [specs/plan.md](../../specs/plan.md) v0.12 ([L-0026](../../ledger/L-0026-a-minimal-reference-runner.md)).
- 2026-11-23 Plan v0.14 ([L-0029](../../ledger/L-0029-two-tracks-no-calendar-waits.md)): dependencies updated for the two-track plan.
- 2026-12-11 Owner exception: CP-0055 starts before CP-0020 closes. Build on `mai/cp-0055-build` from `main`, use the approved #152 settlement, and keep `workNext` and `recordRun` behind a thin pinned interface with a contract fake. The installed CLI on this baseline has no `move` command, so the Owner's pre-CLI append path records this move; re-run it with `tenet move` when CP-0020 provides that command.
- 2026-12-11 CP-0020 builder handoff: re-check the runner's `runner/src/core-api.ts` parameter names, return shapes, and diagnostic handling against the merged `workNext` and `recordRun` exports.
