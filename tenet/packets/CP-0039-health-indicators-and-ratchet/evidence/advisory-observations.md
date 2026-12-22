# CP-0039 advisory health observations

Baseline: commit [`934b9edd`](https://github.com/vedprakash-m/tenet/commit/934b9edd) (PR [#236](https://github.com/vedprakash-m/tenet/pull/236), merged `2026-12-16T15:30:09Z`), `level: observe`, `rules.health-ratchet: advise`, and all three indicators (`changed-line-coverage`, `cognitive-complexity`, `architecture-cycles`) in `advise` mode.

Window: **26** first-parent pull requests merged to `main` from `934b9edd..f670d276` (`#247` through `#259`; note `#250` merged into `#189` prior to `#189` merging to `main` and touched only `runner/src/` and `test/runner/`).

This is an **advisory observation record only**. It adds no gates and proposes no threshold changes (`tenet.yaml` and `.tenet/health-baseline.json` are unchanged).

## Method

- Collected `tenet-health` CI artifacts (`coverage.lcov`, `complexity.json`, `snapshot.json`) from completed `main` workflow runs (`pr-242` `49855713853`, `pr-221` `49833962564`, `pr-231` `49847767443`, `pr-256` `49926381426`, `pr-220` `49944165112`, `pr-258` `49948327033`, `pr-260` `49952669232`, `pr-261` `49953167111`, `pr-259` `49961483144`).
- Evaluated each merge `sha^1..sha` with `evaluateHealth` (`dist/verify/health.js`) and `buildCoverageReport` / `buildArchitectureReport` (`scripts/health-report.mjs`) against the committed baseline (`27,335 / 31,869 = 85.77%` line coverage, `-5%` tolerance floor `80.77%`; `215` cognitive-complexity baseline findings; `0` architecture cycles).
- Reviewed each `regressed` alert manually against its diff to record human agreement and false alarms.

## Observations across 26 merged PRs

| # | PR | Merged (`UTC`) | Touched `src/**/*.ts` | `changed-line-coverage` | `cognitive-complexity` | `architecture-cycles` | Human agreement | False alarm |
|---|---|---|---|---|---|---|---|---|
| 1 | [#247](https://github.com/vedprakash-m/tenet/pull/247) | `2026-12-16T15:30:31Z` | `src/install/upgrade.ts`, `src/install/writes.ts` (`69` lines) | `regressed` (`50/69`, `72.5%` < `80.77%` floor) | `improved` (`excess: 0`) | `holding` (`excess: 0`) | Agree (`recordKitDirectories` in `src/install/upgrade.ts:255-269` is uncovered) | No |
| 2 | [#241](https://github.com/vedprakash-m/tenet/pull/241) | `2026-12-16T15:30:53Z` | None | `not-applicable` | `not-applicable` | `not-applicable` | Agree (test-only PR) | No |
| 3 | [#245](https://github.com/vedprakash-m/tenet/pull/245) | `2026-12-16T15:31:15Z` | `src/core/messages.ts`, `src/verify/record.ts` (`13` lines) | `regressed` (`8/13`, `61.5%`, `lowSample: true`) | `improved` (`excess: 0`) | `holding` (`excess: 0`) | Mixed (`[low]` helps: 5 uncovered lines in `src/verify/record.ts:880-882, 887-888` are wording updates in existing branches) | Low-sample advisory (`lowSample: true`) |
| 4 | [#246](https://github.com/vedprakash-m/tenet/pull/246) | `2026-12-16T15:31:37Z` | None | `not-applicable` | `not-applicable` | `not-applicable` | Agree (test-only PR) | No |
| 5 | [#243](https://github.com/vedprakash-m/tenet/pull/243) | `2026-12-16T15:31:58Z` | None | `not-applicable` | `not-applicable` | `not-applicable` | Agree (scripts/docs/evidence/test) | No |
| 6 | [#221](https://github.com/vedprakash-m/tenet/pull/221) | `2026-12-16T15:32:20Z` | None | `not-applicable` | `not-applicable` | `not-applicable` | Agree (evidence/test only) | No |
| 7 | [#231](https://github.com/vedprakash-m/tenet/pull/231) | `2026-12-16T16:34:26Z` | None | `not-applicable` | `not-applicable` | `not-applicable` | Agree (packet memos only) | No |
| 8 | [#233](https://github.com/vedprakash-m/tenet/pull/233) | `2026-12-16T17:10:06Z` | None | `not-applicable` | `not-applicable` | `not-applicable` | Agree (definition memo only) | No |
| 9 | [#242](https://github.com/vedprakash-m/tenet/pull/242) | `2026-12-16T17:10:53Z` | `src/mcp/index.ts`, `src/views/reconstruction.ts` (`275` lines) | `improved` (`266/275`, `96.7%`) | `regressed` (`excess: 2`: `src/views/reconstruction.ts:141` score `23`, `:185` score `60` > max `15`) | `holding` (`excess: 0`) | Agree (`96.7%` coverage is strong; complexity `60` and `23` accurately flag decomposition targets) | No |
| 10 | [#189](https://github.com/vedprakash-m/tenet/pull/189) | `2026-12-16T20:12:43Z` | `src/work/assignments.ts` (`3` lines; runner changes + `#250` outside `src/`) | `improved` (`3/3`, `100%`, `lowSample: true`) | `improved` (`excess: 0`) | `holding` (`excess: 0`) | Agree | No |
| 11 | [#252](https://github.com/vedprakash-m/tenet/pull/252) | `2026-12-16T21:28:47Z` | None | `not-applicable` | `not-applicable` | `not-applicable` | Agree (`test/runner/` only) | No |
| 12 | [#254](https://github.com/vedprakash-m/tenet/pull/254) | `2026-12-16T21:35:58Z` | None | `not-applicable` | `not-applicable` | `not-applicable` | Agree (`scripts/` + `test/` only) | No |
| 13 | [#255](https://github.com/vedprakash-m/tenet/pull/255) | `2026-12-16T21:36:08Z` | `src/commands/board.ts`, `src/commands/verify.ts`, `src/verify/records.ts` (`74` lines) | `improved` (`67/74`, `90.5%`) | `improved` (`excess: 0`) | `holding` (`excess: 0`) | Agree | No |
| 14 | [#238](https://github.com/vedprakash-m/tenet/pull/238) | `2026-12-16T22:03:08Z` | None | `not-applicable` | `not-applicable` | `not-applicable` | Agree (`docs/` only) | No |
| 15 | [#224](https://github.com/vedprakash-m/tenet/pull/224) | `2026-12-16T22:05:53Z` | `src/commands/verify.ts`, `src/core/messages.ts`, `src/verify/bundle.ts`, `src/verify/forge.ts`, `src/verify/record.ts`, `src/verify/run-checks.ts` (`84` lines) | `holding` (`72/84`, `85.7%` within `5%` floor) | `holding` (`excess: 0`) | `holding` (`excess: 0`) | Agree (`85.7%` coverage; only defensive error branches uncovered) | No |
| 16 | [#244](https://github.com/vedprakash-m/tenet/pull/244) | `2026-12-16T22:08:41Z` | None | `not-applicable` | `not-applicable` | `not-applicable` | Agree (docs/scripts/workflow/tests) | No |
| 17 | [#249](https://github.com/vedprakash-m/tenet/pull/249) | `2026-12-16T22:41:13Z` | None | `not-applicable` | `not-applicable` | `not-applicable` | Agree (`tenet.yaml` + tests) | No |
| 18 | [#256](https://github.com/vedprakash-m/tenet/pull/256) | `2026-12-16T22:57:42Z` | None | `not-applicable` | `not-applicable` | `not-applicable` | Agree (release workflow only) | No |
| 19 | [#253](https://github.com/vedprakash-m/tenet/pull/253) | `2026-12-16T23:53:11Z` | `src/core/messages.ts`, `src/specs/check.ts` (`8` lines) | `improved` (`8/8`, `100%`, `lowSample: true`) | `holding` (`excess: 0`) | `holding` (`excess: 0`) | Agree | No |
| 20 | [#248](https://github.com/vedprakash-m/tenet/pull/248) | `2026-12-16T23:53:52Z` | `src/install/upgrade.ts` (`5` lines) | `improved` (`5/5`, `100%`, `lowSample: true`) | `holding` (`excess: 0`) | `holding` (`excess: 0`) | Agree | No |
| 21 | [#257](https://github.com/vedprakash-m/tenet/pull/257) | `2026-12-17T00:05:43Z` | None | `not-applicable` | `not-applicable` | `not-applicable` | Agree (`runner/` + `test/runner/` only) | No |
| 22 | [#220](https://github.com/vedprakash-m/tenet/pull/220) | `2026-12-17T00:44:26Z` | None | `not-applicable` | `not-applicable` | `not-applicable` | Agree (docs/non-`src` only) | No |
| 23 | [#258](https://github.com/vedprakash-m/tenet/pull/258) | `2026-12-17T01:11:18Z` | None | `not-applicable` | `not-applicable` | `not-applicable` | Agree (fixed `main` CI cancellation of `tenet-health` artifacts) | No |
| 24 | [#260](https://github.com/vedprakash-m/tenet/pull/260) | `2026-12-17T01:40:29Z` | `src/commands/result.ts`, `src/work/assignments.ts` (`10` lines) | `improved` (`10/10`, `100%`, `lowSample: true`) | `holding` (`excess: 0`) | `holding` (`excess: 0`) | Agree | No |
| 25 | [#261](https://github.com/vedprakash-m/tenet/pull/261) | `2026-12-17T01:43:54Z` | None | `not-applicable` | `not-applicable` | `not-applicable` | Agree (docs only) | No |
| 26 | [#259](https://github.com/vedprakash-m/tenet/pull/259) | `2026-12-17T02:42:08Z` | `src/specs/deltas.ts` (`14` lines) | `improved` (`14/14`, `100%`, `lowSample: true`) | `holding` (`excess: 0`) | `holding` (`excess: 0`) | Agree | No |

## Summary

- **Applicability precision:** All `16 / 26` PRs touching zero `src/**/*.ts` files evaluated as `not-applicable` with zero noisy findings.
- **Helpful regressions:** `2 / 26` (`#247` coverage on `recordKitDirectories`; `#242` complexity `23` and `60` in `src/views/reconstruction.ts`), both valid.
- **Low-sample noise:** `1 / 26` (`#245`, `8/13`, `lowSample: true`) on wording edits in existing error branches; `lowSample: true` cleanly marked it low-sample in advisory output.
- **False-alarm rate:** `0 / 26` full-sample false alarms (`0.0 / 100 PRs`); `1 / 26` including `[low]`-flagged noise (`3.8 / 100 PRs`).
- **CI artifact reliability:** Before `#258` (`7adea363`), rapid merges cancelled 16 intermediate `main` CI runs (`cancel-in-progress: true`); after `#258`, all subsequent `main` merges (`#258`, `#260`, `#261`, `#259`) retained `tenet-health` artifacts cleanly.
