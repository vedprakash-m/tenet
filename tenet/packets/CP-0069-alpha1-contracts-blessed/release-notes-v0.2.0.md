# Tenet 0.2.0

This release protects alpha.1 work with settled contracts, replayable records, rule modes, pull-request decisions and a fuller board.

## CP-0069 · Alpha.1 contracts settled

Users get one consistent contract set for the protect build. The scope covers the alpha.1 plan, kernel, CI, records, board, decisions, evidence, loops and message wording. Requirements: CP-0069 AC-1 through AC-6.

## CP-0049 · Kernel schemas

Users get eleven typed kernel schemas for subject, actor, claim, evidence, decision, event, work, criteria, step assignment, step result and loop. Legacy packet history migrates into replayable work and event records without losing the read-only source snapshot. Requirements: R-010, R-173, R-179, R-180.

## CP-0007 · Events and reduction

Users get one replay model for work events, deterministic reduction, aliases, leases, forge observations and strict readers for existing proof and rule records. Requirements: R-018, R-030, R-037, R-039, R-091, R-185, R-186, R-200, R-201, R-203.

## CP-0050 · Gate, levels and rule modes

Users get enforce and advise rule modes, `tenet level` and `tenet rules`, complete gate results and recorder conclusions. A stricter rule mode needs an approved policy decision. The backtest covers `tests-not-weakened` and `protected-surfaces` only (L-0052). Requirements: R-031, R-202, R-215.

## CP-0019 · Decisions on pull requests

Users get immutable decision requests and presentations, forge-bound answers, replay-safe observations, native or reply approval handling, blessing decisions and not-useful findings. Requirements: R-090, R-101, R-102, R-108, R-123, R-177, R-203. Decision capture is proven against fixtures and the independent decision cases; the live forge replay in `tenet-sandbox` comes in 0.2.1 (L-0053).

## CP-0008 · Full board

Users get the full work, decision, review, run, friction and 30-day flow board. Alpha.0 fields stay valid, and `board --since`, `--fetch` and `--open` let users filter and read the board. The same snapshot renders JSON, Markdown and self-contained HTML. Requirements: R-032, R-073, R-082, R-216.

## Backtest and gate evidence

ALG-09 now notes `tests-renamed` when a test keeps its assertion lines while changing name (L-0051 B-1, #121/#119). L-0051 also freezes a fresh 100-PR `microsoft/BotFramework-WebChat` cohort and L-0052 fixes the target policy to the protect column of tech-spec.md §6.1.

The evaluator trial passed in two isolated sessions, byte for byte against both the expected result and each other (#123). The final 100-PR backtest has 1 false block per 100 and a mean of 0.2 active Tenet minutes per PR over 100 PRs. The timings of the two blocked PRs are an Owner estimate (L-0054, #124). The 0.2.0 gate audit (#125) records the exact-head CI and release-gate evidence.
