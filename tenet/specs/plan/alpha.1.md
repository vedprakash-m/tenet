---
tenet: {spec: 1, doc: plan, level: L2, version: "0.1", owner: ved}
sections:
  _preamble: { state: draft, digest: sha256:11cc312a7d99e59508d78530be301e88a6d0ef0c731d0b33325377291be54392, flags: [] }
  cp-0049:
    state: draft
    digest: sha256:0459a88a94ad6aeb2056852cfacf161ebd96b231405178bd47d7dd0181413e23
    flags: []
  cp-0007:
    state: draft
    digest: sha256:96aa2a8db8ad7705a144d522d90ea842921f42e3933f30238cc3b43bfd89f502
    flags: []
  cp-0050:
    state: draft
    digest: sha256:06863f5a806bb718a83afd641f3c25909cbd65c01da968f81d58dc1aef9e6ed0
    flags: []
  cp-0019:
    state: draft
    digest: sha256:f35768a8e6a0e48c7e8a15c3f126ce8825226bb56f987e1385e6dd791a77ec2c
    flags: []
  cp-0008:
    state: draft
    digest: sha256:c289a3feabf213445fdc22ba771a20413afce83829581d233b111e4aedf20ab3
    flags: []
---
# Tenet plan: 0.1.0-alpha.1 (protect)

> Level L2 · Draft for Owner approval · Budget: 6,000 tokens · Part of [plan.md](../plan.md)

**Context card.** Build CP-0049 → CP-0007 → CP-0050, then CP-0019 and CP-0008. Keep alpha.0 records readable. Before alpha.1 implementation, the Owner blesses the CP-0069 scope (L-0047), and the independent writer refreshes the old fixtures to the 0.1.x formats before they are used, including in the evaluator trial (OD-3). Use [technical specification](../tech-spec.md) (TS), [kernel](../tech-spec/kernel.md) (K), [contracts](../tech-spec/contracts.md) (C), [CI](../tech-spec/ci.md), [algorithms](../tech-spec/algorithms.md), [agents](../tech-spec/agents.md), [evidence](../tech-spec/evidence.md) and [messages](../tech-spec/messages.md). Use the existing JSON envelope and run the proving command on Linux, Windows and macOS.

## CP-0049

**Kernel schemas · R-010, R-173, R-179, R-180**

1. *Needs:* CP-0052 and CP-0053, and CP-0069's blessed scope (L-0047). Read TS §3, C §§1, 11, 13–14, evidence §1, K §§1–3, agents §5 (including both worked loops), and messages §3. Use released alpha.0 schemas and current packet records as the compatibility baseline.
2. *Owns:* `kit/schemas/{subject,actor,claim,evidence,decision,event,work,criteria,step-assignment,step-result,loop}.json`, the schema registry and generated types for these names, `pkg/migrations/`, its published runtime entry point and allow-list entry, and `test/schemas/kernel/`. Register referenced schema IDs before compiling validators. Keep `assignment.json` for onboarding and keep `packet.json` and `tenet-yaml.json` available under their current names.
3. *Exports:* Eleven Draft 2020-12 schemas with IDs `https://vedprakash-m.github.io/tenet/schemas/0.1/<name>.json`. Load them through the existing schema API. The primitive minima and nested fields are in TS §3, evidence payloads in evidence §1, and step assignment, result and loop shapes in agents §5 and C §14. `criteria.json` validates `{schema_version: 1, work, implements: [string], acceptance: [{id, text, class, methods: [string], pass_rule, test_ids: [string]}]}`. `migratePacket(old: unknown) → {work: WorkV1 | null, events: EventV1[], problems: Finding[]}`. An imported work record is `{schema_version: 1, id, title, type, lane, priority, due, levels, serves, implements, milestone, source, blocked_by, unblocks, candidate, appetite, spent, owner_role, claimed_by, x-legacy-packet}` with observed legacy values. New identities follow TS §3.
4. *Behavior:* Validate both minimal and full records. Reject unknown keys on fixed-shape objects except `^x-` extensions. Omitted optional facts stay unknown. Put the evidence variants in `evidence.json` under `$defs` and validate by `kind` when both it and `payload` are present. Accept reserved proof, simulation and differential payloads as data. Validate the five loop step kinds and all three `route.on` branches in the schema. The consumer uses 20 when `limits.steps` is absent (OD-2), and graph checks stay in `check --pack`. Migration preserves the old identity and a read-only `x-legacy-packet` snapshot of the parsed original, including stage, status, endpoint and extensions (OD-1). A valid history row at index zero emits `work.created` with empty `prev`. Later observed station rows emit `work.moved`, and holding-status rows (`blocked|waiting-owner|parked|active|cancelled|superseded`) emit `work.status`. Keep their original `x-legacy-entry` and link each emitted event to the preceding emitted one. Preserve legacy-only forms on import, including `standard` lane. Use the snapshot to show facts unavailable in replay, with authority taken only from eligible recorded events.

   Imported ULIDs have the unsigned 48-bit UTC epoch millisecond value followed by the first 10 bytes of SHA-256 of UTF-8 RFC 8785 `{work: old.id, index, entry}` in network order. Encode 10 uppercase Crockford timestamp characters with two leading zero bits, then 16 suffix characters. `index` is the original zero-based row position and `entry` the original parsed row. Supply seconds to minute-only UTC values for the timestamp and emitted event time, leaving the original `entry.at` in the hash. Use ancestry for equal-time imported rows and C §1's monotonic rule for live events.
5. *Edge cases:* Invalid identity, missing history or invalid creation returns `work: null` and no events, with the known validation findings. For an invalid later row, report one `TN-SCHEMA` finding per invalid field in JSON Pointer order, skip the row, and retain its original index for computing later IDs. Reject invalid calendar values and rows that cannot be canonicalized. Use strict `finding.json`, with the pointer in the message and fix (OD-4). Preserve duplicate history rows and leave source records intact. Reject incomplete claims and unknown fixed-shape keys, and accept valid extensions.
6. *Out of scope:* Evaluation, signing and execution. Reserve proof, simulation and differential eligibility until their methods ship.
7. *Fixtures:* In `test/schemas/kernel/<schema>/`, use `minimal`, `full`, `unknown-key`, `missing-required` and `invalid-value`. Include nested extensions, review location, reserved payloads, both worked loops and invalid routes. In `migration/`, cover `legacy`, `repeat`, `duplicate-history`, `malformed` and `all-current-packets`. Use independent `pkg/conformance/kernel-schemas/` p01–p10 and n01–n06 by name.
8. *Proving:* `npm test -- test/schemas/kernel`. Named invalid fixtures fail as expected. Migrate all current packet files twice and compare the canonical bytes. Validate both runs.

## CP-0007

**Events and reduction · R-018, R-030, R-037, R-039, R-091, R-185, R-186, R-200, R-201, R-203**

1. *Needs:* CP-0049, TS §§3, 5, 6.2, ALG-01 and ALG-05, CI §§3–4, K §§1–2, C §§1, 11, 13, and messages §3. Use the observed L-0030 rows as host evidence and 0.1.0/0.1.1 writer output as the alpha.0 compatibility baseline.
2. *Owns:* `src/kernel/{subjects,events,reduce,aliases,leases}.ts` and `test/kernel/{subjects,events}/`. Reuse core hash and alias helpers. Own the raw tree and path-safe batch readers in `src/core/git.ts` and the event templates in `src/core/messages.ts`. Own the lifecycle dispatcher and observation storage in `src/commands/verify.ts`, `src/verify/{forge,record,records}.ts` and `kit/workflows/tenet.yml`. Publish `pkg/conformance/events/` and use its cases read-only. Board publication and retention have separate release acceptance.
3. *Exports:* `subject(revision, exclusions) → Promise<Subject>`, `readEvents(revision, work) → Promise<{revision, events, findings}>`, `reduce(events, pack, asOf) → {state, justified_station, tentative_moves, conflicts, findings, applied, held}`, `recordForgeEvent(input) → Promise<{recorded: true, event} | {recorded: false, reason: "stale-forge-event", observation}>`, `readProofRecord(path, bytes) → {kind, schema_version, data, unknown_fields}`, `deriveAlias(ulid, existingAliases) → string`, `activeLeases(events, asOf) → Lease[]` and `overlaps(leases, paths) → LeaseOverlap[]`. The read context supplies the repository and project or records store. Replay input supplies the recorded pack and eligible authority with the facts in K §1.
4. *Behavior:* Use ALG-01's filtered SHA-256 for the named revision (OD-6) and one path-safe committed-event batch (TS §5). With a dirty working-tree request return `TN-SUBJ-DIRTY` and no subject. Apply ALG-05 and K §1. `TN-EV-ORPHAN` warns and holds its causal descendants (OD-5). `reduce` follows cause, while `tenet move` and the gate test legal moves. An authorized resolution naming every head becomes the new head (OD-7). Tentative moves carry no authority and flip at the deadline. Use the CI §3 trigger table (OD-8). The input supplies event time, merged status when available, current head and time, and heads in the pinned work stream. Record `{repository, pr, action, delivery, head_sha, resource_url?, recorded_at, signed: false}` under `data.forge`. Use repository, PR and delivery as the idempotency key. Exact redelivery returns the original result. An older event or head mismatch returns the stale observation. Conflicting events at the same time remain observations until fresher state or a resolution identifies the current one. Only a creation event starts a stream. Ready, converted-to-draft and close observations can move work only to a legal pack destination. A merged close records observed endpoint `integrated` and an unmerged close records null. Preserve existing proof, latest and rule records and their writer interface.

   Read proof JSON v1, latest JSON and monthly rule JSONL as strict UTF-8 (K §2 and CI §4). Use `kind: proof|latest|rule-log` and null schema version for versionless records. Preserve the object or array and list unknown JSON Pointers in order. Malformed bytes, paths or data and unsupported versions give `TN-SCHEMA` at the record path. Compare complete `CP-` aliases, extending one Crockford character from the same SHA-256 digest on each collision. Keep lease reporting advisory.
5. *Edge cases:* Hold cycles, cross-work links, duplicate-ID dependents and incomplete resolves as K §1 specifies. Exercise delayed parents, exact redelivery, fresh/stale/tied forge events, alias collisions, unusual byte paths, malformed and unsupported records, time at expiry, lease release by take ID and path overlap.
6. *Out of scope:* Gate decisions, signatures and exclusive leases.
7. *Fixtures:* In `test/kernel/events/` keep cycles, orphans, duplicate, conflict, resolve and close. Add delayed parent, lease release, byte path, malformed-record and 10,000-event tests. Use `events/` p01 and p09 for subjects, p02–p05 and n01–n05 for replay, p06 and n05 for forge observations, p07 for leases and deadlines, and p08 and n06 for the real proof, latest and rule-log wire formats (OD-3).
8. *Proving:* `npm test -- test/kernel/subjects test/kernel/events`. Compare canonical results and ordered findings over fixed event permutations. Verify the alpha.0 input bytes and known values survive. Hash the same synthetic tree bytes on each OS, separately from ordinary committed-tree parity. For 10,000 committed events assert one blob batch, no per-event subprocess or working-tree read, and identical in-memory and committed replay, including applied and held counts.

## CP-0050

**Gate, levels and rule modes · R-031, R-202, R-215**

1. *Needs:* CP-0007, TS §§3, 4, 6.1, ALG-06 and ALG-07, CI §§3, 10, K §§2, 4, C §§1, 8, 13, and messages §3.
2. *Owns:* `src/kernel/gate.ts`, `src/policy/{index,load,modes}.ts`, `src/commands/{level,rules}.ts`, the outcome adapter in `src/verify/record.ts`, `kit/schemas/results/{level,rules}.json`, and `test/kernel/gate/`. Extend the existing `ruleMode` resolver. Use the independent gate and evaluator-trial fixtures read-only.
3. *Exports:* `evaluateGate(input: GateInput) → GateResult` uses `{evaluated_at, work, subject, policy, claims, evidence, decisions, frozen, conflict, stop, review, rounds_remaining}` from one projected snapshot and returns the complete ALG-07 output. `ruleMode(policy, rule) → RuleMode` resolves explicit modes or pack/level defaults through TS §6.1. `level(target, {cwd, now, decision}) → {previous_level, level, mode_changes, warnings}` writes only after authorization. `rules(ruleId?, mode?, {cwd, now, decision?})` lists `{rules: [{rule, mode, would_block_count, not_useful_count}]}` or changes one rule and returns `{rule, previous_mode, mode}`. The recorder adapter `gateConclusion(gate, level) → {conclusion, badge, degraded}` applies CI §10 to the existing card.
4. *Behavior:* Validate target policy and freshness. Evaluate every applicable ALG-07 row. Return its verdict, disposition, ordered reasons, blocker and next action. `blocking.rule` is `"always-enforce"` for rows 1–4 (OD-9). Any promotion to a stricter rule mode requires an approved change-policy decision (`TN-POLICY-RULE-DECISION`). Self-waivers fail with `TN-GATE-SELF-WAIVE`. Backtest the fixed 100-PR cohort and time active work per K §4.
5. *Edge cases:* Advisory and enforced failures together, expiry at the deadline, stronger policy, changed requirements, missing inputs and incomplete backtest.
6. *Out of scope:* Signing, forge replies and undeclared policy changes.
7. *Fixtures:* `test/kernel/gate/{mixed,expired,stale,stop,unknown}/`, one input for every ALG-07 row, `pkg/conformance/gate/`, and the refreshed `pkg/conformance/evaluator-trial/` (OD-3). Validate `test/kernel/gate/backtest/manifest.json` against `pkg/evals/backtest/cohort.yaml` with the exact versioned wire shape in K §4.
8. *Proving:* `npm test -- test/kernel/gate` runs the independent gate/trial projections and validates the backtest manifest. An enforced failure never weakens disposition. Incomplete coverage gives `TN-BACKTEST-INCOMPLETE`. Require 100 adjudicated, timed PRs, fewer than two false blocks per 100, and mean active Tenet time under two minutes per PR. Preserve canonical evaluator-trial results, thresholds, reasons, numerator, denominator, coverage, per-rule counts and total active minutes.

## CP-0019

**Decisions on pull requests · R-090, R-101, R-102, R-108, R-123, R-177, R-203**

1. *Needs:* CP-0050, CI §§3, 4, 6, K §3, TS §3, and messages §3. Use L-0030's observed rows as existing host evidence.
2. *Owns:* `src/verify/decisions.ts`, the decision binding in `src/verify/{forge,record,records}.ts` and `src/commands/verify.ts`, `kit/workflows/tenet.yml` and `test/verify/{decisions/,workflows.test.ts}`. Consume the existing gate result. Use independent `pkg/conformance/decisions/` cases read-only.
3. *Exports:* `makeRequest(input: DecisionRequestInput) → DecisionRequest` uses the named RFC 8785 tuple in K §3. `renderRequest(request) → string` gives the LF Markdown in K §3. `recordAnswer(request, event, snapshot) → {decision: Decision | null, observation: DecisionObservation, findings: Finding[]}` uses CP-0049 decision and finding fields, the forge event and pinned request/evaluation snapshot from K §3 and CI §§3, 6, and the independent observation projections.
4. *Behavior:* Persist the immutable request and presentation reference before accepting a match. Failed persistence yields no decision. Bind the actor, reviewed commit, current presented request, evaluation, scope and proof. Use CI §3's single table for native review, reply, ready, draft and close (OD-8). Preserve source identity and use source ID, request ID, evaluation ID and content digest as the exact-redelivery key. Retain stale, withdrawn and ambiguous observations. Record below-verify self-acceptance with `proof.self_accepted: true` and use `TN-DEC-SELF-VERIFY` at verify or above. `/tenet bless` records `approve` named `bless-section` with `recorded: "forge"`. `/tenet not-useful` records a `not-useful` observation with `finding_id` and null decision.
5. *Edge cases:* Two pending requests, same-commit edits, an unlisted actor, late and concurrent replies, revocation, repeated delivery and exact-section blessing.
6. *Out of scope:* Person-present activation and unobserved host guarantees.
7. *Fixtures:* `test/verify/decisions/{approve,late,edited,concurrent,unlisted,bless,self-accepted,not-useful,duplicate}/`. Map all 15 independent cases to the local test suites in `manifest.json`.
8. *Proving:* `npm test -- test/verify/decisions` checks those projections. In `tenet-sandbox` replay native approval, reply approval, stale edit, ambiguous reply, ready, draft and close. Keep the observed workflow payloads, trusted-token evidence, decision records, check conclusions and redelivery results. Each answer must bind only its historical question and evaluation.

## CP-0008

**Full board · R-032, R-073, R-082, R-216**

1. *Needs:* CP-0050, TS §8, C §§5, 8, 13, K §§1, 2, 4, and messages §3. Read CP-0049 decision records from fixtures before CP-0019 integration.
2. *Owns:* `src/commands/board.ts` and `src/views/{specs-board,board}.ts`, full-board projection, publication, `--since`, `--fetch` and `--open`, `kit/schemas/board.json` and generated `Board`, and `test/views/`. Retain CP-0053 tests and use both independent board galleries read-only.
3. *Exports:* Keep `board(options) → SpecsBoard` and `renderSpecsBoard(board) → string` in `specs-board.ts`. Replace the old internal alias with `renderBoard(board: Board) → {markdown, html}` only in `board.ts`. `projectBoard(snapshot: BoardSnapshot, now, since?) → Board` consumes the read-only SpecsBoard, reduced work/events, decisions, proof/rules, trust and optional cost records. All formats use the same snapshot. The projector makes no live forge reads.
4. *Behavior:* Keep `schema_version: 1` and alpha.0 output valid (OD-10). Add `items[].justified_station`, `items[].tentative`, and `items[].self_accepted` for below-verify owner merges. Keep claim ID arrays. Add `modes: Record<rule, RuleMode>`, `findings`, `since`, and `friction`, and show conflicts as `[{work, heads}]`. Use `decision_queue[]: {request_id, work, target, decision_kind, actor_eligible, expires_at}`, `review_queue[]: {work, judge, round, status, requires_human}`, and `active_runs[]: {work, station, step, attempt, adapter, started_at}` (C §5). Record each rule's `refusals, overrides, waivers, not_useful, total_checks, not_useful_pct, false_blocks, false_blocks_per_100, flagged_for_demotion`. Apply the minimum sample of 20 changes or 10 findings (L-0048) and strict thresholds `not_useful_pct > 10` or `false_blocks_per_100 > 2`.

   Resolve a reachable `--since` ref once and filter `items`, `decision_queue`, `review_queue` and `specs` to changed records, preserving order. Invalid or unreachable refs give `TN-USAGE-REF`. Read external refs only with explicit allowed `--fetch`. Downgrade trust older than seven days to detected, or unavailable without any observation. Show changed record tips and tampered events in `findings` (`TN-RECORD-TIP` and `TN-EV-DUP`).

   **Flow (OD-11, [L-0048](../../ledger/L-0048-alpha1-formula-answers.md)).** Use `asOf − 30 days <= at < asOf` in UTC and select records by each metric’s end event. For work metrics creation is `work.created`. Verified work ends at its first recorded `checked` or `integrated` endpoint with claims satisfied (TS §8). Use the lane at that outcome. Metrics use `{value, unit, sample_size}` except cost. Count the observations used and use null at sample size zero. For durations in hours, report nearest-rank median and p85 on sorted samples (rank `ceil(p × n)`, no interpolation), rounded to one decimal. Round percentage rates to one decimal. Units are `hours`, `percent`, `changes/week` and `changes`, or the recorded cost unit. Report measures for groups of work and never rank people or agents.

   | Metric | Start, end, and calculation |
   |---|---|
   | `verified_per_week_by_lane` | Creation to first verified outcome. Divide each lane’s 30-day count by 30/7 and round to one decimal. |
   | `lead_time_hours` | Creation to first verified outcome. Use elapsed hours when both times are known. |
   | `lane_mix_quick_express_pct` | Creation to first verified outcome. Divide quick plus express by all verified outcomes. |
   | `decision_wait_hours` | First presentation of a request to its first accepted answer. Use elapsed hours. |
   | `cost` | Creation to first verified outcome. Report one mean of comparable costs per outcome with the same unit and source as `{value, unit, status, source, sample_size}`. Use `status: "estimated"` if any included cost is estimated and `status: "unavailable"` when costs cannot be compared. Missing cost adds no sample. |
   | `escapes` | First verified outcome to a recorded escape adjudication. Use each work item’s latest adjudication in the window. The sample is all adjudicated work, and the value counts confirmed escapes. |
   | `autonomy_share` | Creation to first verified outcome. Exclude incomplete attribution. Report the percentage with agents in all five roles (selection, authorship, review, authorization and release) and no human edit. |

   Start LF Markdown with `<repo> · <branch> <rev> · level <level>` and show nonempty sections in order: Waiting for you, Blocked, Changed since you looked, Friction, Flow, then specification sections and the remaining details. First four labels carry counts. An empty work list says `No active work items.` Render the same escaped values in one self-contained UTF-8 HTML file with inline styles and no external resources. Keep generated views untracked.
5. *Edge cases:* Empty change set, missing cost, old records, changed ref, conflict, stale trust and cold large workload.
6. *Out of scope:* External store, campaign creation or management, and current-policy re-evaluation. Show recorded campaigns read-only (OD-12), or an empty list where none exist.
7. *Fixtures:* Retain `pkg/conformance/board/` as the CP-0053 gallery and `pkg/conformance/full-board/` as the alpha.1 gallery. In `test/views/{specs-board,full-board,publication,performance}/` cover empty, legacy, tentative, conflict, friction, no-cost, changed, since, fetch, open and changed-ref cases. The R-082 workload has 500 packets, 10,000 event files and 5,000 commits.
8. *Proving:* `npm test -- test/views` compares byte-pinned alpha.0 views and the alpha.1 gallery's JSON, LF Markdown and self-contained HTML facts. Measure five runs per format in fresh and warm processes over the R-082 workload. Report every duration and nearest-rank p95 (L-0048 Q-7). Require under 10 s cold and under 3 s warm on all three platforms. Check that no generated view enters Git status.
