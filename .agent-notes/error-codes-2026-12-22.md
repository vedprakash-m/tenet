# Error-code coverage — 2026-12-22

Scope: `tenet/specs/tech-spec/contracts.md` and `messages.md`, every `.ts/.js/.mjs/.cjs` under `src/` and `runner/src/`, and literal test assertions under `test/`. The canonical message registry is not counted as an emission. Wildcard families are not concrete codes.

## Categories

### Documented but never emitted (3)

- `TN-ACC-UNPASSED` — registry or specification only
- `TN-MIG-LEGACY` — registry or specification only
- `TN-PROTECTED` — registry or specification only

### Emitted but not documented (20)

- `TN-USAGE-AGENT` — `src/commands/agent.ts:190`
- `TN-USAGE-BLESS` — `src/commands/bless.ts:13`, `src/onboard/bless.ts:751`
- `TN-USAGE-BOARD` — `src/commands/board.ts:489`, `src/commands/board.ts:493`
- `TN-USAGE-COMMAND` — `src/cli.ts:356`, `src/cli.ts:392`
- `TN-USAGE-CONTEXT` — `src/commands/context.ts:26`, `src/commands/context.ts:30`, `src/context/index.ts:335`, `src/context/index.ts:339`
- `TN-USAGE-CWD` — `src/cli.ts:323`, `src/cli.ts:328`
- `TN-USAGE-DOCTOR` — `src/commands/doctor.ts:15`, `src/commands/doctor.ts:19`
- `TN-USAGE-FIX` — `src/commands/fix.ts:11`, `src/commands/fix.ts:15`
- `TN-USAGE-LEVEL` — `src/commands/level.ts:76`, `src/commands/level.ts:90`
- `TN-USAGE-MCP` — `src/cli.ts:159`, `src/cli.ts:160`, `src/mcp/index.ts:494`, `src/mcp/index.ts:498`
- `TN-USAGE-ONBOARD` — `src/commands/onboard.ts:92`, `src/commands/onboard.ts:97`, `src/commands/onboard.ts:102`, `src/onboard/card.ts:224`
- `TN-USAGE-OPTION-VALUE` — `src/cli.ts:216`, `src/cli.ts:223`, `src/cli.ts:244`
- `TN-USAGE-PARALLEL` — `runner/src/runner.ts:2364`
- `TN-USAGE-REMOVE` — `src/commands/remove.ts:54`, `src/commands/remove.ts:58`
- `TN-USAGE-RULES` — `src/commands/rules.ts:253`, `src/commands/rules.ts:270`
- `TN-USAGE-RUNNER` — `runner/src/cli.ts:265`
- `TN-USAGE-SPLIT` — `src/commands/split.ts:12`, `src/commands/split.ts:16`
- `TN-USAGE-UNKNOWN-FLAG` — `src/cli.ts:213`, `src/cli.ts:364`
- `TN-USAGE-UPGRADE` — `src/commands/upgrade.ts:38`, `src/commands/upgrade.ts:42`
- `TN-USAGE-VERIFY` — `src/commands/verify.ts:54`

### Emitted but no literal test assertion found (26)

- `TN-CITE-TEST` — `src/specs/check.ts:445`, `src/specs/citations.ts:65`, `src/views/specs-board.ts:246`
- `TN-DEC-AMBIGUOUS` — `src/verify/decisions.ts:174`, `src/verify/decisions.ts:179`, `src/verify/decisions.ts:240`
- `TN-DEC-EXPIRED` — `src/verify/decisions.ts:174`, `src/verify/decisions.ts:179`, `src/verify/decisions.ts:234`
- `TN-DEC-SELF-VERIFY` — `src/verify/decisions.ts:175`, `src/verify/decisions.ts:256`
- `TN-EV-CROSS-WORK` — `src/kernel/reduce.ts:8`, `src/kernel/reduce.ts:167`
- `TN-EV-NO-CREATE` — `src/kernel/reduce.ts:8`, `src/kernel/reduce.ts:367`
- `TN-EV-RESOLVE` — `src/kernel/reduce.ts:8`, `src/kernel/reduce.ts:392`, `src/views/board.ts:62`, `src/views/board.ts:384`
- `TN-GATE-APPROVE-NOT-EVIDENCE` — `src/kernel/gate.ts:148`, `src/kernel/gate.ts:283`
- `TN-GATE-CONFLICT` — `src/kernel/gate.ts:315`
- `TN-GATE-FROZEN` — `src/kernel/gate.ts:307`
- `TN-GATE-STOP` — `src/kernel/gate.ts:345`, `runner/src/runner.ts:1173`
- `TN-GATE-TRUST` — `src/kernel/gate.ts:357`
- `TN-KIT-INVALID` — `src/install/doctor.ts:150`, `src/install/doctor.ts:151`, `src/policy/kit.ts:62`, `src/policy/kit.ts:95`
- `TN-KIT-MISSING` — `src/install/doctor.ts:145`, `src/install/doctor.ts:147`, `src/install/doctor.ts:268`, `src/install/doctor.ts:271`
- `TN-POLICY-INCOMPATIBLE` — `src/core/output.ts:109`, `src/kernel/gate.ts:22`, `src/kernel/gate.ts:23`, `src/kernel/gate.ts:215`
- `TN-POLICY-RULE-DECISION` — `src/core/output.ts:111`, `src/policy/modes.ts:29`, `src/verify/record.ts:902`, `src/verify/record.ts:1109`
- `TN-RECORD-NOT-KEPT` — `src/commands/verify.ts:592`, `src/commands/verify.ts:593`
- `TN-SPEC-DUP-SECTION` — `src/specs/parse.ts:63`, `src/specs/parse.ts:644`
- `TN-SPEC-VISION-WAITS-FOR-PRD` — `src/specs/check.ts:63`, `src/specs/check.ts:317`
- `TN-USAGE-BLESS` — `src/commands/bless.ts:13`, `src/onboard/bless.ts:751`
- `TN-USAGE-PARALLEL` — `runner/src/runner.ts:2364`
- `TN-USAGE-RUNNER` — `runner/src/cli.ts:265`
- `TN-USAGE-SPLIT` — `src/commands/split.ts:12`, `src/commands/split.ts:16`
- `TN-USAGE-UPGRADE` — `src/commands/upgrade.ts:38`, `src/commands/upgrade.ts:42`
- `TN-WORK-EXISTS` — `src/core/output.ts:115`, `src/work/operations.ts:194`, `src/work/operations.ts:317`
- `TN-WORK-LEASE` — `src/work/operations.ts:640`

## Message text differences

Canonical `src/core/messages.ts` and `messages.md` §2 are checked by `test/core/messages.test.ts` (`every canonical diagnostic template exactly matches messages.md`). This audit found no new literal differences; `TN-USAGE-*` is a wildcard and its concrete commands use the generic template. The `TN-MIG-LEGACY` entry is in `messages.md` §3 but absent from the canonical source registry and from source emissions. `TN-ACC-UNPASSED` and `TN-PROTECTED` have canonical registry text but no concrete source emissions found. `TN-USAGE-INIT` is emitted dynamically in `src/commands/init.ts:28`, despite not appearing as a literal in source. Concrete `TN-USAGE-*` emissions below are covered by the wildcard; only their explicit rows are absent.

## Concrete code inventory

| Code | Contract | Messages | Source / runner | Test assertions |
|---|---|---|---|---|
| `TN-ACC-DUP-ID` | yes | yes | `src/reports/acceptance.ts:76`, `src/reports/acceptance.ts:77` | `test/reports/reports.test.ts:84`, `test/reports/reports.test.ts:438`, `test/verify/attest/candidate-stale/candidate-stale.test.ts:140` |
| `TN-ACC-MISSING-ID` | yes | yes | `src/reports/acceptance.ts:70`, `src/reports/acceptance.ts:71` | `test/reports/reports.test.ts:83`, `test/reports/reports.test.ts:440`, `test/verify/attest/candidate-stale/candidate-stale.test.ts:204` |
| `TN-ACC-UNPASSED` | yes | yes | — | — |
| `TN-BACKTEST-INCOMPLETE` | yes | yes | `src/kernel/gate.ts:482`, `src/kernel/gate.ts:495` | `test/kernel/gate/gate.test.ts:440` |
| `TN-BLESS-INFERRED` | yes | yes | `src/core/output.ts:114`, `src/onboard/bless.ts:281`, `src/onboard/bless.ts:587` | `test/onboard/bless/bless.test.ts:78` |
| `TN-BLESS-NO-TTY` | yes | yes | `src/core/output.ts:84`, `src/onboard/bless.ts:204`, `src/onboard/bless.ts:709` | `test/onboard/bless/bless.test.ts:70` |
| `TN-BLESS-OPEN-CONFLICT` | yes | yes | `src/core/output.ts:113`, `src/onboard/bless.ts:125` | `test/onboard/bless/bless.test.ts:109`, `test/onboard/bless/bless.test.ts:119`, `test/onboard/bless/bless.test.ts:463` |
| `TN-BUDGET` | yes | yes | `src/specs/check.ts:53`, `src/specs/check.ts:194` | `test/check/check.test.ts:382`, `test/check/check.test.ts:1195`, `test/verify/record.test.ts:576` |
| `TN-BUDGET-WARN` | yes | yes | `src/specs/check.ts:54`, `src/specs/check.ts:203` | `test/check/check.test.ts:379` |
| `TN-CITE-FILE` | yes | yes | `src/specs/check.ts:436`, `src/specs/citations.ts:46`, `src/views/specs-board.ts:238` | `test/check/check.test.ts:323`, `test/check/check.test.ts:809`, `test/check/check.test.ts:918`, `test/check/check.test.ts:938`, `test/core/messages.test.ts:53` |
| `TN-CITE-HEADING` | yes | yes | `src/specs/check.ts:442`, `src/specs/citations.ts:59`, `src/views/specs-board.ts:242` | `test/specs/conformance.test.ts:426` |
| `TN-CITE-RANGE` | yes | yes | `src/specs/check.ts:439`, `src/specs/citations.ts:41`, `src/specs/citations.ts:55`, `src/views/specs-board.ts:250` | `test/check/check.test.ts:347`, `test/specs/review-r4.test.ts:186`, `test/specs/review-r4.test.ts:191`, `test/specs/review-r4.test.ts:196` |
| `TN-CITE-TEST` | yes | yes | `src/specs/check.ts:445`, `src/specs/citations.ts:65`, `src/views/specs-board.ts:246` | — |
| `TN-DEC-ACTOR` | yes | yes | `src/verify/decisions.ts:174`, `src/verify/decisions.ts:213`, `src/verify/health-governance.ts:46`, `src/verify/health-governance.ts:51` | `test/health/mutation-gaps.test.ts:123`, `test/health/mutation-gaps.test.ts:134`, `test/health/mutation-gaps.test.ts:149`, `test/health/mutation-gaps.test.ts:713` |
| `TN-DEC-AMBIGUOUS` | yes | yes | `src/verify/decisions.ts:174`, `src/verify/decisions.ts:179`, `src/verify/decisions.ts:240` | — |
| `TN-DEC-CONFLICT` | yes | yes | `src/verify/decisions.ts:174`, `src/verify/decisions.ts:306` | `test/verify/decisions/independent.test.ts:164` |
| `TN-DEC-EXPIRED` | yes | yes | `src/verify/decisions.ts:174`, `src/verify/decisions.ts:179`, `src/verify/decisions.ts:234` | — |
| `TN-DEC-KEY-REVOKED` | yes | yes | `src/verify/decisions.ts:175` | `test/verify/decisions/decisions.test.ts:104`, `test/verify/decisions/independent.test.ts:108` |
| `TN-DEC-SELF-VERIFY` | yes | yes | `src/verify/decisions.ts:175`, `src/verify/decisions.ts:256` | — |
| `TN-DEC-STALE` | yes | yes | `src/verify/decisions.ts:175`, `src/verify/decisions.ts:179`, `src/verify/decisions.ts:223`, `src/verify/health-governance.ts:61`, `src/verify/health-governance.ts:61` | `test/health/mutation-gaps.test.ts:171` |
| `TN-ENV-ADAPTER-MISSING` | yes | no | `runner/src/adapters/index.ts:63`, `runner/src/adapters/index.ts:110`, `runner/src/doctor.ts:100`, `runner/src/runner.ts:2285` | `test/runner/runner.test.ts:3477` |
| `TN-ENV-ADAPTER-UNTESTED` | yes | no | `runner/src/adapters/index.ts:121`, `runner/src/doctor.ts:35`, `runner/src/doctor.ts:117` | `test/runner/runner.test.ts:2721` |
| `TN-ENV-GIT` | yes | yes | `src/cli.ts:129`, `src/cli.ts:134`, `src/core/output.ts:92`, `src/install/doctor.ts:81`, `src/install/doctor.ts:345` | `test/cli/cli.test.ts:153`, `test/cli/cli.test.ts:208`, `test/install/conformance.test.ts:1499`, `test/install/doctor.test.ts:108`, `test/install/preflight.test.ts:575` |
| `TN-ENV-GIT-FAILED` | yes | yes | `src/commands/board.ts:75`, `src/commands/board.ts:79`, `src/commands/verify.ts:307`, `src/commands/verify.ts:308`, `src/core/output.ts:93` | `test/cli/audit-regressions.test.ts:40`, `test/cli/audit-regressions.test.ts:50`, `test/runner/refusals.test.ts:110`, `test/runner/refusals.test.ts:128`, `test/runner/refusals.test.ts:138` |
| `TN-ENV-LINE-ENDINGS` | yes | yes | `src/commands/verify.ts:247`, `src/commands/verify.ts:248`, `src/core/output.ts:94` | `test/verify/group-c.test.ts:628`, `test/verify/group-c.test.ts:654`, `test/verify/group-c.test.ts:666` |
| `TN-ENV-NO-COMMIT` | yes | yes | `src/commands/verify.ts:322`, `src/commands/verify.ts:323`, `src/core/output.ts:95`, `src/onboard/bless.ts:715`, `src/onboard/card.ts:229` | `test/onboard/command-and-refresh.test.ts:323` |
| `TN-ENV-NODE` | yes | yes | `src/cli.ts:121`, `src/core/output.ts:91`, `src/install/doctor.ts:81`, `src/install/doctor.ts:336` | `test/cli/cli.test.ts:90`, `test/cli/cli.test.ts:146`, `test/core/output.test.ts:6` |
| `TN-ENV-NOT-GIT` | yes | yes | `src/core/output.ts:96`, `src/install/doctor.ts:81`, `src/install/doctor.ts:348`, `src/install/preflight.ts:57`, `src/install/preflight.ts:100` | `test/install/commands.test.ts:375`, `test/install/commands.test.ts:397`, `test/install/conformance.test.ts:1500`, `test/install/doctor.test.ts:112`, `test/install/doctor.test.ts:140` |
| `TN-ENV-OFFLINE` | yes | yes | `src/cli.ts:397`, `src/core/output.ts:98` | `test/views/publication/publication.test.ts:75` |
| `TN-ENV-REGISTRY` | yes | yes | `src/core/output.ts:99`, `src/install/integrity.ts:44`, `src/install/integrity.ts:50`, `src/install/integrity.ts:52`, `src/install/integrity.ts:268` | `test/cli/cli.test.ts:260`, `test/install/cli.test.ts:498`, `test/install/integrity.test.ts:76`, `test/install/integrity.test.ts:98` |
| `TN-EV-CROSS-WORK` | yes | yes | `src/kernel/reduce.ts:8`, `src/kernel/reduce.ts:167` | — |
| `TN-EV-CYCLE` | yes | yes | `src/kernel/reduce.ts:8`, `src/kernel/reduce.ts:181`, `src/views/board.ts:59`, `src/views/board.ts:209` | `test/views/full-board/full-board.test.ts:680` |
| `TN-EV-DUP` | yes | yes | `src/kernel/reduce.ts:8`, `src/kernel/reduce.ts:155`, `src/views/board.ts:60`, `src/views/board.ts:166`, `src/views/board.ts:486` | `test/views/full-board/full-board.test.ts:247` |
| `TN-EV-NO-CREATE` | yes | yes | `src/kernel/reduce.ts:8`, `src/kernel/reduce.ts:367` | — |
| `TN-EV-ORPHAN` | yes | yes | `src/kernel/reduce.ts:8`, `src/kernel/reduce.ts:15`, `src/kernel/reduce.ts:170`, `src/views/board.ts:61`, `src/views/board.ts:70` | `test/kernel/replay/close/close.test.ts:65` |
| `TN-EV-RESOLVE` | yes | yes | `src/kernel/reduce.ts:8`, `src/kernel/reduce.ts:392`, `src/views/board.ts:62`, `src/views/board.ts:384` | — |
| `TN-GATE-APPROVE-NOT-EVIDENCE` | yes | yes | `src/kernel/gate.ts:148`, `src/kernel/gate.ts:283` | — |
| `TN-GATE-CLAIM` | yes | yes | `src/kernel/gate.ts:379`, `src/verify/health-governance.ts:60` | `test/cli/cli.test.ts:190`, `test/kernel/gate/gate.test.ts:341`, `test/kernel/gate/gate.test.ts:572`, `test/kernel/gate/gate.test.ts:573`, `test/kernel/gate/gate.test.ts:588` |
| `TN-GATE-CONFLICT` | yes | yes | `src/kernel/gate.ts:315` | — |
| `TN-GATE-FROZEN` | yes | yes | `src/kernel/gate.ts:307` | — |
| `TN-GATE-REVIEW` | yes | yes | `src/kernel/gate.ts:369` | `test/onboard/scenarios.test.ts:169` |
| `TN-GATE-SELF-WAIVE` | yes | yes | `src/kernel/gate.ts:133`, `src/verify/health-governance.ts:54` | `test/health/conformance.test.ts:281`, `test/health/mutation-gaps.test.ts:155` |
| `TN-GATE-STOP` | yes | yes | `src/kernel/gate.ts:345`, `runner/src/runner.ts:1173` | — |
| `TN-GATE-TRUST` | yes | yes | `src/kernel/gate.ts:357` | — |
| `TN-GATE-UNKNOWN` | yes | yes | `src/core/diff-mapper.ts:22`, `src/kernel/gate.ts:126`, `src/kernel/gate.ts:325`, `src/policy/load.ts:464`, `src/policy/load.ts:465` | `test/core/messages.test.ts:41`, `test/health/conformance.test.ts:126`, `test/health/cp-0061/evaluate.test.ts:69`, `test/health/mutation-gaps.test.ts:123`, `test/health/mutation-gaps.test.ts:127` |
| `TN-HEALTH-BASELINE` | yes | yes | `src/verify/health.ts:618` | `test/health/conformance.test.ts:282` |
| `TN-HEALTH-CONFIG-CHANGED` | yes | yes | `src/reports/health.ts:148`, `src/verify/health-record.ts:27`, `src/verify/health-tighten.ts:67`, `src/verify/health-tighten.ts:84`, `src/verify/health.ts:268` | `test/core/parsers.property.test.ts:442`, `test/health/conformance.test.ts:283`, `test/health/cp-0061/evaluate.test.ts:70`, `test/health/cp-0062/conformance.test.ts:175`, `test/health/cp-0065/evaluate.test.ts:135` |
| `TN-HEALTH-INCOMPATIBLE` | yes | yes | `src/verify/health-matrix.ts:38`, `src/verify/health-matrix.ts:50`, `src/verify/health-matrix.ts:51`, `src/verify/health-matrix.ts:54`, `src/verify/health-matrix.ts:55` | `test/health/conformance.test.ts:284`, `test/health/cp-0061/conformance.test.ts:21`, `test/health/cp-0061/conformance.test.ts:149`, `test/health/cp-0061/conformance.test.ts:151`, `test/health/cp-0061/conformance.test.ts:153` |
| `TN-HEALTH-PROVENANCE` | yes | yes | `src/verify/health-matrix.ts:38`, `src/verify/health-matrix.ts:53`, `src/verify/health-paired.ts:51`, `src/verify/health-paired.ts:109`, `src/verify/health-paired.ts:109` | `test/health/conformance.test.ts:285`, `test/health/cp-0061/conformance.test.ts:150`, `test/health/cp-0061/evaluate.test.ts:65`, `test/health/cp-0061/evaluate.test.ts:66`, `test/health/cp-0062/conformance.test.ts:23` |
| `TN-HEALTH-REGRESSED` | yes | yes | `src/verify/health-governance.ts:60`, `src/verify/health-paired.ts:51`, `src/verify/health-paired.ts:186`, `src/verify/health.ts:677` | `test/core/messages.test.ts:56`, `test/health/conformance.test.ts:286`, `test/health/conformance.test.ts:338`, `test/health/conformance.test.ts:339`, `test/health/cp-0061/evaluate.test.ts:58` |
| `TN-INIT-EXISTS` | yes | yes | `src/core/output.ts:112`, `src/install/upgrade.ts:385`, `src/install/upgrade.ts:386`, `src/install/upgrade.ts:405`, `src/install/upgrade.ts:407` | `test/install/conformance.test.ts:1332`, `test/install/conformance.test.ts:1479` |
| `TN-INIT-NO-TTY` | yes | yes | `src/commands/init.ts:61`, `src/commands/init.ts:62`, `src/core/output.ts:85` | `test/install/commands.test.ts:131` |
| `TN-INTERNAL` | yes | yes | `src/cli.ts:430`, `src/cli.ts:431`, `src/commands/doctor.ts:46`, `src/commands/doctor.ts:47`, `src/commands/init.ts:52` | `test/cli/audit-regressions.test.ts:40`, `test/cli/audit-regressions.test.ts:53`, `test/cli/audit-regressions.test.ts:62`, `test/cli/audit-regressions.test.ts:108`, `test/cli/audit-regressions.test.ts:113` |
| `TN-KIT-EDITED` | yes | yes | `src/bindings/agents-md.ts:578`, `src/bindings/agents-md.ts:620`, `src/commands/build.ts:35`, `src/commands/build.ts:49`, `src/install/doctor.ts:143` | `test/check/check.test.ts:811`, `test/check/check.test.ts:840`, `test/check/check.test.ts:964`, `test/check/check.test.ts:970`, `test/install/doctor.test.ts:359` |
| `TN-KIT-INVALID` | yes | yes | `src/install/doctor.ts:150`, `src/install/doctor.ts:151`, `src/policy/kit.ts:62`, `src/policy/kit.ts:95` | — |
| `TN-KIT-MISSING` | yes | yes | `src/install/doctor.ts:145`, `src/install/doctor.ts:147`, `src/install/doctor.ts:268`, `src/install/doctor.ts:271`, `src/policy/kit.ts:48` | — |
| `TN-LOCK-INVALID` | yes | yes | `src/install/doctor.ts:137`, `src/install/doctor.ts:138`, `src/install/doctor.ts:159`, `src/install/doctor.ts:160`, `src/install/doctor.ts:201` | `test/core/parsers.property.test.ts:292`, `test/core/parsers.property.test.ts:293`, `test/core/parsers.property.test.ts:294`, `test/install/cli.test.ts:472`, `test/install/cli.test.ts:479` |
| `TN-LOCK-MISMATCH` | yes | yes | `src/install/doctor.ts:141`, `src/policy/kit.ts:197`, `src/policy/kit.ts:208`, `src/policy/kit.ts:209`, `src/specs/check.ts:56` | `test/check/check.test.ts:811`, `test/check/check.test.ts:840`, `test/check/check.test.ts:964`, `test/check/check.test.ts:971`, `test/core/parsers.property.test.ts:295` |
| `TN-LOCK-MISSING` | yes | yes | `src/install/doctor.ts:134`, `src/install/doctor.ts:135`, `src/install/doctor.ts:163`, `src/policy/kit.ts:139`, `src/policy/kit.ts:153` | `test/install/doctor.test.ts:84`, `test/install/doctor.test.ts:124`, `test/install/doctor.test.ts:163` |
| `TN-MIG-LEGACY` | yes | yes | — | `test/schemas/kernel/kernel.test.ts:164`, `test/schemas/kernel/kernel.test.ts:177` |
| `TN-ONBOARD-REQUIRED` | yes | yes | `src/specs/check.ts:57`, `src/specs/check.ts:602` | `test/install/cli.test.ts:225` |
| `TN-PATH-ESCAPE` | yes | yes | `src/commands/onboard.ts:27`, `src/commands/result.ts:29`, `src/core/fs.ts:28`, `src/core/fs.ts:31`, `src/install/remove.ts:58` | `test/cli/audit-regressions.test.ts:114`, `test/core/fs.test.ts:63`, `test/core/fs.test.ts:64`, `test/core/fs.test.ts:65`, `test/core/fs.test.ts:77` |
| `TN-POLICY-ALPHA0-CAP` | yes | yes | `src/policy/load.ts:138`, `src/policy/load.ts:140`, `src/policy/load.ts:151`, `src/policy/load.ts:153`, `src/verify/record.ts:443` | `test/policy/policy.test.ts:37`, `test/verify/record.test.ts:546` |
| `TN-POLICY-BRANCH` | yes | yes | `src/policy/load.ts:357`, `src/policy/load.ts:359` | `test/policy/policy.test.ts:240` |
| `TN-POLICY-INCOMPATIBLE` | yes | yes | `src/core/output.ts:109`, `src/kernel/gate.ts:22`, `src/kernel/gate.ts:23`, `src/kernel/gate.ts:215`, `src/kernel/gate.ts:217` | — |
| `TN-POLICY-LEVEL-UNAVAILABLE` | yes | yes | `src/policy/load.ts:102`, `src/policy/load.ts:104` | `test/policy/policy.test.ts:33`, `test/policy/policy.test.ts:61` |
| `TN-POLICY-LOOSEN` | yes | yes | `src/commands/rules.ts:218`, `src/commands/rules.ts:227`, `src/core/output.ts:108`, `src/kernel/gate.ts:22`, `src/kernel/gate.ts:235` | `test/cli/audit-regressions.test.ts:140`, `test/policy/policy.test.ts:78`, `test/policy/policy.test.ts:97`, `test/policy/policy.test.ts:109` |
| `TN-POLICY-MISSING` | yes | yes | `src/bindings/agents-md.ts:561`, `src/bindings/agents-md.ts:562`, `src/commands/agent.ts:180`, `src/core/output.ts:97`, `src/policy/load.ts:218` | `test/check/check.test.ts:1066`, `test/check/check.test.ts:1068`, `test/cli/audit-regressions.test.ts:53`, `test/cli/audit-regressions.test.ts:59`, `test/cli/wiring.test.ts:87` |
| `TN-POLICY-RULE` | yes | yes | `src/commands/rules.ts:237`, `src/commands/rules.ts:240`, `src/core/output.ts:110`, `src/policy/load.ts:117`, `src/policy/load.ts:118` | `test/cli/cli.test.ts:199`, `test/core/output.test.ts:14`, `test/core/output.test.ts:15`, `test/kernel/gate/gate.test.ts:286`, `test/kernel/gate/gate.test.ts:293` |
| `TN-POLICY-RULE-DECISION` | yes | yes | `src/core/output.ts:111`, `src/policy/modes.ts:29`, `src/verify/record.ts:902`, `src/verify/record.ts:1109` | — |
| `TN-POLICY-SCHEMA` | yes | yes | `src/commands/rules.ts:59`, `src/commands/rules.ts:67`, `src/onboard/assignment.ts:142`, `src/policy/load.ts:67`, `src/policy/load.ts:67` | `test/health/cp-0061/conformance.test.ts:152`, `test/health/cp-0061/evaluate.test.ts:68`, `test/onboard/smoke-regressions.test.ts:42`, `test/policy/policy.test.ts:94` |
| `TN-PROTECTED` | yes | yes | — | — |
| `TN-RECORD-BUNDLE` | yes | yes | `src/verify/bundle.ts:54`, `src/verify/safe-failure.ts:106` | `test/verify/attest/candidate-stale/candidate-stale.test.ts:169`, `test/verify/attest/candidate-stale/candidate-stale.test.ts:179`, `test/verify/attest/candidate-stale/candidate-stale.test.ts:189`, `test/verify/attest/conformance/signed-evidence.test.ts:190`, `test/verify/attest/conformance/signed-evidence.test.ts:190` |
| `TN-RECORD-NOT-KEPT` | yes | yes | `src/commands/verify.ts:592`, `src/commands/verify.ts:593` | — |
| `TN-RECORD-STALE-DELIVERY` | yes | yes | `src/verify/record.ts:515` | `test/verify/stale-delivery.test.ts:57`, `test/verify/stale-delivery.test.ts:63` |
| `TN-RECORD-TIP` | yes | yes | `src/views/board.ts:63`, `src/views/board.ts:70`, `src/views/board.ts:1118` | `test/views/full-board/full-board.test.ts:247` |
| `TN-REMOVE-NO-TTY` | yes | yes | `src/commands/remove.ts:11`, `src/commands/remove.ts:12`, `src/core/output.ts:86` | `test/cli/group-e.test.ts:110` |
| `TN-REPORT-MALFORMED` | yes | yes | `src/commands/verify.ts:267`, `src/onboard/findings.ts:160`, `src/reports/errors.ts:3`, `src/reports/errors.ts:15`, `src/reports/health.ts:46` | `test/core/parsers.property.test.ts:318`, `test/reports/reports.test.ts:481`, `test/reports/reports.test.ts:504` |
| `TN-REPORT-MISSING` | yes | yes | `src/commands/verify.ts:267`, `src/onboard/findings.ts:160`, `src/reports/errors.ts:3`, `src/reports/errors.ts:11`, `src/verify/health-matrix.ts:38` | `test/health/cp-0061/conformance.test.ts:148`, `test/health/cp-0061/conformance.test.ts:261`, `test/health/cp-0061/evaluate.test.ts:63`, `test/health/cp-0061/evaluate.test.ts:95`, `test/health/cp-0061/evaluate.test.ts:96` |
| `TN-RUNNER-BUSY` | yes | no | `runner/src/runner.ts:1129`, `runner/src/state.ts:438`, `runner/src/state.ts:613`, `runner/src/worktrees.ts:117`, `runner/src/worktrees.ts:132` | `test/runner/e2e-loop.ts:705`, `test/runner/runner.test.ts:116`, `test/runner/runner.test.ts:2664`, `test/runner/runner.test.ts:2847`, `test/runner/runner.test.ts:3034` |
| `TN-RUNNER-CONFIG` | yes | no | `runner/src/errors.ts:94` | `test/runner/e2e-loop.ts:821`, `test/runner/refusals.test.ts:67`, `test/runner/refusals.test.ts:97`, `test/runner/refusals.test.ts:502`, `test/runner/refusals.test.ts:513` |
| `TN-SCHEMA` | yes | yes | `src/commands/agent.ts:33`, `src/commands/agent.ts:33`, `src/commands/agent.ts:171`, `src/commands/board.ts:91`, `src/commands/board.ts:97` | `test/check/check.test.ts:698`, `test/check/check.test.ts:1004`, `test/check/check.test.ts:1034`, `test/check/check.test.ts:1036`, `test/cli/audit-regressions.test.ts:115` |
| `TN-SEALED-DIRTY` | yes | yes | `src/commands/verify.ts:270`, `src/commands/verify.ts:272`, `src/commands/verify.ts:277`, `src/verify/record.ts:1001`, `src/verify/run-checks.ts:191` | `test/verify/attest/conformance/signed-evidence.test.ts:116`, `test/verify/attest/record-fixtures.ts:102`, `test/verify/attest/signed/sealed.test.ts:12`, `test/verify/attest/signed/sealed.test.ts:41`, `test/verify/attest/signed/sealed.test.ts:45` |
| `TN-SPEC-BLESSED-COPY` | yes | yes | `src/context/index.ts:139`, `src/install/upgrade.ts:123`, `src/install/upgrade.ts:124`, `src/onboard/bless.ts:499`, `src/specs/check.ts:59` | `test/context/context.test.ts:205` |
| `TN-SPEC-DUP-ID` | yes | yes | `src/specs/check.ts:60`, `src/specs/check.ts:244`, `src/specs/check.ts:250`, `src/specs/check.ts:275`, `src/specs/check.ts:691` | `test/check/check.test.ts:479`, `test/check/check.test.ts:481`, `test/check/check.test.ts:650`, `test/check/check.test.ts:664`, `test/check/check.test.ts:679` |
| `TN-SPEC-DUP-SECTION` | yes | yes | `src/specs/parse.ts:63`, `src/specs/parse.ts:644` | — |
| `TN-SPEC-INFERRED` | yes | yes | `src/specs/check.ts:61`, `src/specs/check.ts:375` | `test/check/check.test.ts:896` |
| `TN-SPEC-MISSING-ID` | yes | yes | `src/specs/parse.ts:67`, `src/specs/parse.ts:260`, `src/specs/parse.ts:281`, `src/specs/parse.ts:304`, `src/specs/parse.ts:616` | `test/check/check.test.ts:562`, `test/check/check.test.ts:573`, `test/onboard/cp0071-escalations.test.ts:90`, `test/specs/conformance.test.ts:313`, `test/specs/review-r4.test.ts:158` |
| `TN-SPEC-NO-FRONT` | yes | yes | `src/specs/check.ts:243`, `src/specs/front-matter.ts:125` | `test/onboard/cp-0068-front-matter.test.ts:45`, `test/onboard/cp-0068-front-matter.test.ts:123` |
| `TN-SPEC-REQ-META` | yes | yes | `src/specs/check.ts:64`, `src/specs/check.ts:407`, `src/specs/parse.ts:71`, `src/specs/parse.ts:244`, `src/specs/parse.ts:288` | `test/check/check.test.ts:1123`, `test/specs/conformance.test.ts:314`, `test/specs/conformance.test.ts:315`, `test/specs/review-r4.test.ts:149` |
| `TN-SPEC-UNCOVERED-VISION` | yes | yes | `src/specs/check.ts:62`, `src/specs/check.ts:315` | `test/check/check.test.ts:408`, `test/check/check.test.ts:410`, `test/check/check.test.ts:438`, `test/check/check.test.ts:446`, `test/check/check.test.ts:454` |
| `TN-SPEC-VISION-WAITS-FOR-PRD` | no | yes | `src/specs/check.ts:63`, `src/specs/check.ts:317` | — |
| `TN-SUBJ-DIRTY` | yes | yes | `src/commands/onboard.ts:120`, `src/kernel/subjects.ts:38`, `src/kernel/subjects.ts:39`, `src/onboard/bless.ts:395`, `src/onboard/bless.ts:554` | `test/kernel/subjects/subjects.test.ts:27`, `test/onboard/bless/bless.test.ts:387`, `test/onboard/bless/bless.test.ts:521` |
| `TN-USAGE` | yes | yes | `src/commands/init.ts:28`, `src/commands/init.ts:29`, `src/core/output.ts:83`, `runner/src/runner.ts:2339` | `test/install/cli.test.ts:327` |
| `TN-USAGE-AGENT` | no | no | `src/commands/agent.ts:190` | `test/core/codes/usage.test.ts:11` |
| `TN-USAGE-BLESS` | no | no | `src/commands/bless.ts:13`, `src/onboard/bless.ts:751` | — |
| `TN-USAGE-BOARD` | no | no | `src/commands/board.ts:489`, `src/commands/board.ts:493` | `test/views/specs-board/specs-board.test.ts:594` |
| `TN-USAGE-BUDGET` | yes | yes | `src/context/index.ts:331`, `src/context/index.ts:332` | `test/context/context.test.ts:435` |
| `TN-USAGE-COMMAND` | no | no | `src/cli.ts:356`, `src/cli.ts:392` | `test/core/codes/usage.test.ts:8` |
| `TN-USAGE-CONTEXT` | no | no | `src/commands/context.ts:26`, `src/commands/context.ts:30`, `src/context/index.ts:335`, `src/context/index.ts:339`, `src/context/index.ts:342` | `test/context/context.test.ts:447`, `test/context/context.test.ts:473` |
| `TN-USAGE-CWD` | no | no | `src/cli.ts:323`, `src/cli.ts:328` | `test/core/codes/usage.test.ts:9` |
| `TN-USAGE-DOCTOR` | no | no | `src/commands/doctor.ts:15`, `src/commands/doctor.ts:19` | `test/core/codes/usage.test.ts:12` |
| `TN-USAGE-FIX` | no | no | `src/commands/fix.ts:11`, `src/commands/fix.ts:15` | `test/core/codes/usage.test.ts:13` |
| `TN-USAGE-INIT` | yes | no | `src/commands/init.ts:28` | `test/install/commands.test.ts:365` |
| `TN-USAGE-LEVEL` | no | no | `src/commands/level.ts:76`, `src/commands/level.ts:90` | `test/core/codes/usage.test.ts:14` |
| `TN-USAGE-MCP` | no | no | `src/cli.ts:159`, `src/cli.ts:160`, `src/mcp/index.ts:494`, `src/mcp/index.ts:498`, `src/mcp/index.ts:503` | `test/mcp/mcp.test.ts:478`, `test/mcp/mcp.test.ts:490` |
| `TN-USAGE-ONBOARD` | no | no | `src/commands/onboard.ts:92`, `src/commands/onboard.ts:97`, `src/commands/onboard.ts:102`, `src/onboard/card.ts:224`, `src/onboard/card.ts:241` | `test/core/codes/usage.test.ts:15` |
| `TN-USAGE-OPTION-VALUE` | no | no | `src/cli.ts:216`, `src/cli.ts:223`, `src/cli.ts:244` | `test/core/codes/usage.test.ts:10` |
| `TN-USAGE-PARALLEL` | no | no | `runner/src/runner.ts:2364` | — |
| `TN-USAGE-REF` | yes | yes | `src/commands/board.ts:32`, `src/commands/board.ts:33`, `src/policy/load.ts:212`, `src/policy/load.ts:212` | `test/core/messages.test.ts:49`, `test/views/publication/publication.test.ts:87` |
| `TN-USAGE-REMOVE` | no | no | `src/commands/remove.ts:54`, `src/commands/remove.ts:58` | `test/core/codes/usage.test.ts:16` |
| `TN-USAGE-RULES` | no | no | `src/commands/rules.ts:253`, `src/commands/rules.ts:270` | `test/core/codes/usage.test.ts:17` |
| `TN-USAGE-RUNNER` | no | no | `runner/src/cli.ts:265` | — |
| `TN-USAGE-SPLIT` | no | no | `src/commands/split.ts:12`, `src/commands/split.ts:16` | — |
| `TN-USAGE-UNKNOWN-FLAG` | no | no | `src/cli.ts:213`, `src/cli.ts:364` | `test/core/messages.test.ts:45` |
| `TN-USAGE-UPGRADE` | no | no | `src/commands/upgrade.ts:38`, `src/commands/upgrade.ts:42` | — |
| `TN-USAGE-VERIFY` | no | no | `src/commands/verify.ts:54` | `test/cli/audit-regressions.test.ts:260`, `test/cli/audit-regressions.test.ts:305` |
| `TN-USAGE-WORK` | yes | yes | `src/commands/move.ts:8`, `src/commands/move.ts:8`, `src/commands/work-command.ts:6`, `src/policy/loops.ts:35`, `src/policy/loops.ts:55` | `test/cli/audit-regressions.test.ts:62`, `test/cli/audit-regressions.test.ts:91`, `test/cli/audit-regressions.test.ts:118`, `test/cli/audit-regressions.test.ts:126`, `test/runner/refusals.test.ts:375` |
| `TN-WAIVER-EXPIRED` | yes | yes | `src/verify/health-governance.ts:56` | `test/health/conformance.test.ts:287`, `test/health/mutation-gaps.test.ts:163`, `test/health/mutation-gaps.test.ts:167` |
| `TN-WORK-ATTEMPT` | yes | yes | `src/core/output.ts:118`, `src/work/assignments.ts:339`, `src/work/assignments.ts:407`, `src/work/assignments.ts:461`, `src/work/assignments.ts:481` | `test/work/commands.test.ts:271` |
| `TN-WORK-AUTHORITY` | yes | yes | `src/core/output.ts:120`, `src/work/assignments.ts:56`, `src/work/assignments.ts:69`, `src/work/assignments.ts:76`, `src/work/assignments.ts:81` | `test/work/commands.test.ts:424`, `test/work/commands.test.ts:437`, `test/work/commands.test.ts:460`, `test/work/commands.test.ts:490`, `test/work/commands.test.ts:536` |
| `TN-WORK-DUPLICATE` | yes | yes | `src/work/assignments.ts:399`, `src/work/assignments.ts:649`, `src/work/assignments.ts:904`, `src/work/operations.ts:63`, `src/work/operations.ts:263` | `test/work/commands.test.ts:253`, `test/work/commands.test.ts:299`, `test/work/commands.test.ts:730`, `test/work/commands.test.ts:871`, `test/work/commands.test.ts:908` |
| `TN-WORK-EDGE` | yes | yes | `src/core/output.ts:116`, `src/work/records.ts:299`, `src/work/records.ts:311`, `src/work/records.ts:318` | `test/work/move.test.ts:150` |
| `TN-WORK-EXISTS` | yes | yes | `src/core/output.ts:115`, `src/work/operations.ts:194`, `src/work/operations.ts:317` | — |
| `TN-WORK-LEASE` | yes | yes | `src/work/operations.ts:640` | — |
| `TN-WORK-PIN` | yes | yes | `src/core/output.ts:119`, `src/work/assignments.ts:284`, `src/work/assignments.ts:381`, `src/work/assignments.ts:385`, `src/work/assignments.ts:804` | `test/work/commands.test.ts:1767`, `test/work/commands.test.ts:1771`, `test/work/commands.test.ts:1973`, `test/work/commands.test.ts:1977`, `test/work/commands.test.ts:2085` |
| `TN-WORK-STALE` | yes | yes | `src/commands/verify.ts:339`, `src/commands/verify.ts:346`, `src/core/output.ts:117`, `src/work/assignments.ts:112`, `src/work/assignments.ts:115` | `test/runner/e2e-loop.ts:793`, `test/runner/refusals.test.ts:186`, `test/runner/refusals.test.ts:268`, `test/runner/runner.test.ts:167`, `test/runner/runner.test.ts:683` |

Literal absence is not proof that a fixture has no behavioral coverage. For example, `test/kernel/events/reduce.test.ts` names cross-work and resolution scenarios without spelling every code; `test/verify/decisions/decisions.test.ts` exercises a revoked-key/self-approval fixture without spelling every code. Those paths are identified in the inventory and still warrant explicit code assertions.
