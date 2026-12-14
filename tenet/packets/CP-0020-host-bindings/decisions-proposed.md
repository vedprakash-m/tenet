# CP-0020 proposed decisions

These answer the 11 questions in [preflight.md](preflight.md), plus two found later (D12, and D13 from the CP-0055 preflight). Each item gives the rule I recommend, the exact text and where it goes, one or two alternatives, and the recommendation. The Owner approves or changes them item by item. Nothing here takes effect until the Owner approves it.

**Revision 2.** GPT cross-reviewed the first draft ([#151 comment 7527034050](https://github.com/vedprakash-m/tenet/pull/151#issuecomment-7527034050)). [Revision 2](#revision-2-after-gpts-cross-review) at the end of this file answers each point. Where a rule there differs from the first draft above, Revision 2 wins. [Revision 3](#revision-3-after-the-drafters-self-check) wins over both. The spec text on this branch follows them in that order.

Drafted by the independent reviewer (Sonnet). The reviewer will later review CP-0020's build against the text the Owner approves, not against this draft.

Short names: TS is the [tech spec](../../specs/tech-spec.md), C is [contracts](../../specs/tech-spec/contracts.md), AG is [agents](../../specs/tech-spec/agents.md), K is [kernel](../../specs/tech-spec/kernel.md). Every protected proposal is labelled **Proposed, needs Owner approval**:

- C §8 and C §13: command, result and diagnostic changes.
- R-080: the CLI stays read-only with respect to the forge; `board --fetch`, a host or the recorder may fetch or present requests, but this settlement does not widen that boundary.
- R-041 and AG §6: the adapter contract remains the 0.1.0 slice; runner protocol details belong to CP-0055.
- CI §6: the proposed `close-work` strength and local-proof rule are approval decisions, not settled text.

## How to approve

Answer each item with *approve*, *approve with change: …*, *take alternative A/B*, or *defer*. Items D3, D4 and D6 shape the most code; please settle those first. D1, D2 and D9 change protected text in C §8 or C §13.

| Item | Topic | Recommendation | Touches |
|---|---|---|---|
| D1 | Local verification | Reuse `verify --local`; add `--work` to persist the card | plan, AG §5, C §8 (protected) |
| D2 | Close and move | Close reads replay; forge-owned edges refuse a local move | plan, C §8 (protected), C §13 (protected) |
| D3 | Command forms and results | One table of forms; one shared mutation result | plan, C §8 (protected) |
| D4 | Architecture | Add `src/work/` and `src/bindings/` rows | TS §1 |
| D5 | Work creation and tasks | `new` switches to a clean branch, writes through a staging folder; task key is (work, task) | plan |
| D6 | Assign and result | Files under `.tenet/runs/`, RFC 8785 digests, newest attempt only | plan, AG §5 |
| D7 | Independent test pins | One JSON record per pin in the packet folder | plan, AG §5 |
| D8 | Verify and fix loops | Two small loops; a failure is one blocking gate | plan, AG §5 |
| D9 | Decisions and escalation | `escalate` asks; `decide` and `resolve` answer only where local proof is enough | plan, C §13 (protected) |
| D10 | Leases and resume | Take ID is the generation; `resume` never launches or pushes | plan, AG §5 |
| D11 | Host rendering | One managed block; hosts come from the install manifest | plan |
| D12 | Criteria input | Add a `criteria` input and output; the judge reads the work's instance | AG §5 |
| D13 | Exports the runner needs | `next` and `record --run` (with CP-0055 E2, E3) | plan, C §8 (protected) |

---

## D1. Local verification

**Question.** The contract and the worked build loop say `verify --run-checks --local`. C §8 makes `verify --local` the local mode, says it prints a preview, and says every other mode is CI only. Which command does the loop use, who writes the persisted local card, and who checks that the card matches the assignment?

**Proposed rule.** The loop uses the existing `verify --local`. A new option, `--work <work>`, also writes the card to `.tenet/runs/<work>/card.json` and binds it to the work and to the newest accepted result. `--run-checks` stays CI only. CP-0020 owns `--work` (the contract's "local advisory check entry point"). `tenet assign` checks the match: when an assignment input is `card`, its `source` is that path and its `hash` is the card file's digest, and `assign` refuses `TN-WORK-STALE` if the card's `work`, `result_digest` or `tested_revision` differ from the work's newest accepted result and current HEAD.

**Exact text.**

- Plan 0.1.0, CP-0020 *Exports*: replace "`verify --run-checks --local`" with "`verify --local --work <work>`".
- AG §5 build loop, `checks` step: `run: verify --local --work {work}`, and the paragraph under the loops becomes: "`verify --local --work <work>` runs the checks on the worktree and writes `.tenet/runs/<work>/card.json` (provenance `local`, badge advisory, with `work`, `result_digest` and `tested_revision`) for the judge. `tenet assign` refuses a judge assignment whose card does not match the newest accepted result. The station's exit uses the CI card."
- C §8, `verify` row (**Proposed, needs Owner approval**): after "printing a local preview proof card (…)" add "; `--work <work>` (0.1.0, CP-0020) also writes it to `.tenet/runs/<work>/card.json` bound to the work's newest accepted result and adds `written` to the result".

**Alternatives.**
- A. Add `--run-checks --local` as a new mode. It contradicts "the other modes are CI only" and duplicates the preview code that already ships.
- B. Leave `verify --local` unchanged and have `tenet result` write the card. That mixes a check run into result acceptance and makes `result` slow and environment-dependent.

**Recommendation.** The proposed rule. It reuses shipped code and keeps the CI-only modes untouched.

## D2. Close and move

**Question.** `close` is "subject to the release reconciliation", which no document defines. What is the release boundary, the legal predecessor, the actor, the proof, and the endpoint for each result? When may a local `move` add to forge observations without applying an integration twice?

**Proposed rule.**

1. "Release reconciliation" means: before it appends `work.closed`, `close` replays the work at the pinned records revision (TS §5, K §1) and reads the recorder's observations on the records ref. It never appends a second `work.closed`. If replay already shows a closure, it returns that event with `TN-WORK-DUPLICATE` (warning, exit 0).
2. Legal predecessor: the station `integrate`, or any station for `--cancel` and `--supersede <work>`.
3. Endpoint, computed by replay, never typed:
   - `integrated`: the integrate exit claims hold on the integrated subject (TS §6.2).
   - `checked`: the verify exit claims hold but integrate's were not observed (for example, merged outside the forge binding).
   - `implemented-unverified`: build is done and verify's claims do not hold.
   - `cancelled`: from `--cancel`.
   - `superseded`: from `--supersede <work>`, which names the replacing work.
4. Actor: any actor may close with a computed endpoint, because the endpoint is computed. `--cancel` and `--supersede` need the decision right for the work's area (TS §6.1 `decision_rights`) and append a `decision.made` (kind `choose`, name `close-work`) before `work.closed`.
5. Release boundary: in 0.1.0 `close` covers only the `minimal` pack's endpoints. Release endpoints wait for the standard pack (TS §6.2).
6. Local `move`: in pull-request native mode, the edges `define → build`, `build → verify` and `verify → integrate` belong to the forge (draft, ready for review, merge). A local `move` along one of them refuses `TN-WORK-EDGE` (exit 4) when the work has a pull request, and names the forge action instead. Local `move` handles loop-backs (`verify → build`, `integrate → build`), off-forge work, and work with no pull request. It refuses any edge the pack does not list. If replay already shows the work at the target station, it returns the existing event with `TN-WORK-DUPLICATE`.

**Exact text.**

- Plan 0.1.0, CP-0020 *Behavior*: add "`close` replays the work and computes the endpoint (`integrated`, `checked`, `implemented-unverified`; `cancelled` and `superseded` only with a `close-work` decision) and never appends a second closure. A local `move` refuses forge-owned edges while the work has a pull request."
- C §13 (**Proposed, needs Owner approval**): register `TN-WORK-EDGE` (policy refusal, 4) and `TN-WORK-DUPLICATE` (warning, 0). Shared registration for all new codes is in D3.

**Alternatives.**
- A. Let a local `move` apply any legal edge and rely on ALG-05 to merge duplicates. Two observations of the same edge would then be two state events, and replay would show a conflict for an ordinary race.
- B. Leave `close` out of 0.1.0 and keep closing manual. That leaves the contract's export list incomplete.

**Recommendation.** The proposed rule.

## D3. Command forms and result schemas

**Question.** C §8 lists the work commands without operands, flags, JSON results or exits.

**Proposed rule.** Work selectors accept an alias (`CP-0020`), a work ULID, or `pr-<n>`. When the work is omitted, use the work whose branch `tenet/<alias>-<slug>` is checked out. Otherwise refuse `TN-USAGE-WORK` (exit 2). Every mutation returns the shared result:

```
{work: {alias, id, station, status, lane, endpoint}, events: [event IDs written], next: {action, actor, command}}
```

`events` is empty when nothing was written. `next` comes from the gate (TS §4).

| Command | Form | Result (`--json`) | Writes |
|---|---|---|---|
| `new` | `new <title> --type <work-type> [--lane quick\|careful\|deep] [--parent <work>]` | shared, plus `branch` | packet folder, `work.created` |
| `move` | `move [<work>] --to <station> [--reason <text>]` | shared | `work.moved` |
| `status` | `status [<work>]` | `{work, next, open_requests, leases, conflicts}` | nothing |
| `task done` | `task done [<work>] <task-id>` | shared | `work.changed` |
| `close` | `close [<work>] [--cancel \| --supersede <work>] [--reason <text>]` | shared | `decision.made`?, `work.closed` |
| `resume` | `resume [<work>]` | shared, plus `actions: [{effect, state, action}]` | only finishes partly appended events (D10) |
| `decide` | `decide [<work>] <request-id> --option <option> [--reason <text>]` | shared | `decision.made` |
| `resolve` | `resolve [<work>] --keep <event-id> [--reason <text>]` | shared | `decision.made` (kind `resolve`) |
| `escalate` | `escalate [<work>] --reason <text>` | shared, plus `report` | `work.status`, `decision.requested`, report file |
| `lease` | `lease [<work>] [--paths <path>…] [--minutes <n>]` | shared, plus `lease: {id, expires}` | `lease.taken` |
| `release` | `release [<work>] <lease-id>` | shared | `lease.released` |
| `assign` | `assign [<work>] --step <step-id> [--attempt <n>]` | `{assignment, digest, path}` | `.tenet/runs/<work>/assignments/` |
| `result` | `result [<work>] <result-file>` | shared, plus `accepted: true` | proposed events |
| `inspect` | `inspect [<work>]` | `{work, events, claims, decisions, leases, runs, pins}` | nothing |
| `record` | `record --pin-tests [<work>]` | shared, plus `pin: {id, digest}` | pin record, `evidence.recorded` |
| `skill list` | `skill list [--host <host>]` | `{skills: [{name, source: kit\|project, path, digest, overrides}]}` | nothing |
| `build` | `build --target agents-md [--check]` | `{wrote, unchanged, capabilities}` | managed block, skill files |

Exits follow C §13. Read-only commands (`status`, `inspect`, `skill list`, `build --check`) never write and never take a lease.

New codes (**Proposed, needs Owner approval**, C §13):
- usage, 2: `TN-USAGE-WORK` (no work selected), covered by `TN-USAGE-*`;
- policy refusal, 4: `TN-WORK-EXISTS`, `TN-WORK-EDGE`, `TN-WORK-STALE`, `TN-WORK-ATTEMPT`, `TN-WORK-PIN`, `TN-WORK-AUTHORITY`;
- warning, 0: `TN-WORK-DUPLICATE`, `TN-WORK-LEASE`.

Each also needs a message and fix in messages §2.

**Exact text.** The table goes into plan 0.1.0 CP-0020 as the *Exports* detail, and into C §8 as a new "Work command results" paragraph (**Proposed, needs Owner approval**). The result schemas go to `kit/schemas/results/<command>.json`, per C §8's existing rule.

**Alternatives.**
- A. Let each command define its own result. That is harder for the runner and MCP to consume, and it is how drift starts.
- B. Require the work operand every time. It is simpler, but a host working on a packet branch would have to repeat the alias on every call.

**Recommendation.** The proposed rule.

## D4. Architecture and ownership

**Question.** TS §1's enforced dependency table has no `src/work/` and no `src/bindings/`.

**Proposed rule.** Add two rows and narrow `src/install/` so that it does not reach work logic.

| Directory | Holds | May import |
|---|---|---|
| `src/bindings/` | Host renderings: `agents-md.ts` (AGENTS block, skills, MCP entry, capability table) | `types`, `core`, `policy` |
| `src/work/` | Work records and commands' logic: creation, moves, tasks, close, decisions, escalation, leases, assignments, results, pins, resume | `types`, `core`, `policy`, `specs`, `context`, `reports`, `kernel`, `verify` |

Place `src/bindings/` after `src/mcp/` and before `src/install/`, so that install can render the same block. Place `src/work/` after `src/install/`, and change `src/install/`'s cell to "all above except `verify`". Entry points:
- CLI: one file per command in `src/commands/` (`task done` in `task.ts`, `build` in `build.ts`).
- SDK: one function per command exported from `src/sdk.ts` (A-14's waiver covers the export list).
- Runner: the published SDK only, as now.

**Exact text.** In TS §1, add the two rows above in those positions. The runner row stays unchanged.

**Alternatives.**
- A. Put work logic inside `src/kernel/`. The kernel stays pure reduction and gate today; adding file writes and branch creation would break that.
- B. Put the rendering in `src/install/`. That works, but `build --target agents-md` would then pull in all of install's dependencies.

**Recommendation.** The proposed rule.

## D5. Work creation and task completion

**Question.** Aliases; creating or reusing a branch; how the work record and its creation event land together when the branch exists or a write fails; the source of task IDs; the idempotency key for a repeated completion.

**Proposed rule.**

1. **Alias:** the next free `<prefix>-<nnnn>` from `src/core`'s alias allocator. It checks packet folders and `works/` on the records ref. The prefix is `id_prefix` from policy, default `CP`. The slug is the title in lowercase ASCII with hyphens, at most 40 characters.
2. **Quick lane:** a quick change has no folder (TS §3). `new --lane quick` writes nothing and prints the command that opens the pull request.
3. **Branch:** `new` needs a clean working tree. Otherwise it refuses `TN-WORK-STALE` and names the changed files. It runs `git switch -c tenet/<alias>-<slug>`.
   - If the branch exists and holds a packet with the same ULID, `new` switches to it and returns the existing work with `TN-WORK-DUPLICATE`.
   - If the branch exists without that packet, `new` refuses `TN-WORK-EXISTS`.
   - It never commits, pushes or opens a pull request (R-080). The host, the person or the runner commits.
4. **Atomic write:** write `packet.yaml`, `definition.md`, `tasks.yaml`, `log.md` and `events/<ulid>.json` (the `work.created` event) into `<records>/packets/.staging-<ulid>/`, then rename that folder to `packets/<alias>-<slug>/`. If the rename fails, remove the staging folder and leave the branch. Rerunning `new` with the same title then reuses the branch and writes the packet.
5. **Task IDs:** from `tasks.yaml` `tasks[].id`, written by the definition's author. `task done` refuses an unknown ID with `TN-USAGE-WORK`.
6. **Idempotency:** the key is (work ULID, task ID). If replay already shows the task done, append nothing and return the existing event with `TN-WORK-DUPLICATE`.

**Exact text.** Plan 0.1.0 CP-0020 *Behavior*: "`new` refuses a dirty tree, creates or reuses `tenet/<alias>-<slug>`, and writes the packet and its `work.created` event through a staging folder renamed into place; it never commits. `task done` is idempotent on (work, task)."

**Alternatives.**
- A. Create the branch without switching to it, and write the packet with git plumbing straight into a commit on that branch. The user's tree is untouched, but `new` would then commit, which the contract does not ask for.
- B. Let `new` work on a dirty tree. That risks mixing unrelated edits into the packet's first commit.

**Recommendation.** The proposed rule.

## D6. Assign and result

**Question.** AG §5 gives the wire fields. Still undecided: reference shapes, authority, path scope, attempt identity, hash inputs, stale results, atomicity, and missing optional context.

**Proposed rule.**

1. **Assignment file:** `.tenet/runs/<work>/assignments/<step>-<attempt>.json`. Its digest is `sha256:` over the RFC 8785 bytes of the record. `.tenet/runs/` stays outside the subject (TS §3).
2. **Input reference:** `{name, source, trust, hash}`. `source` is one of a repository path, `event:<id>`, `evidence:<id>` or `pin:<id>`. `hash` is `sha256:` of the file bytes, or of the record's RFC 8785 bytes. `trust` comes from the pack (C §14).
3. **Missing optional context:**
   - `context` is the only optional input. When there is no context, the input is left out (TS §3, "omitted optional facts stay unknown") and dispatch proceeds. `status` shows "context omitted".
   - Every other input the step lists is required. A missing one refuses `TN-WORK-STALE`, names the input, and dispatches nothing.
4. **Attempt:** 1 + the highest attempt of an assignment for (work, step). `--attempt` must equal that number or the newest one. Otherwise `TN-WORK-ATTEMPT`.
5. **Allowed paths:** the definition's declared scope plus the packet folder. A read-only card gets an empty list.
6. **Authority:** the caller must be the owner of the newest unexpired lease on the work, if there is one. The assignment records that lease's take ID (D10). A lease held by another owner refuses `TN-WORK-ATTEMPT`. An expired lease refuses `TN-WORK-STALE`. With no lease, assign proceeds and records none.
7. **Result checks**, in this order. Each failure refuses and stores nothing:
   1. Work, step and attempt match the newest assignment for that step. Otherwise `TN-WORK-ATTEMPT`, and the result is called stale.
   2. `assignment_digest` matches. Otherwise `TN-WORK-STALE`.
   3. The recorded lease take is still current. Otherwise `TN-WORK-ATTEMPT`.
   4. Every output is `<path>@sha256:<hex>`, inside `allowed_paths`, and its hash matches the working tree. Otherwise `TN-PATH-ESCAPE` or `TN-WORK-STALE`.
   5. Every proposed event validates as an event record with the same `work`.
   6. The gate accepts the proposed events (R-018).
8. **Atomic append:** write each accepted event by temp-file-and-rename in ID order.
   - A rerun skips any event whose file already exists with identical bytes.
   - Different bytes are `TN-EV-DUP`.
   - The accepted result is stored at `.tenet/runs/<work>/results/<step>-<attempt>.json`.
   - A repeated identical result returns `TN-WORK-DUPLICATE`.

**Exact text.** AG §5, after "**Result:** …", add: "An assignment is stored at `.tenet/runs/<work>/assignments/<step>-<attempt>.json` and its digest is SHA-256 over its RFC 8785 bytes. Input `source` is a repository path or `event:`, `evidence:` or `pin:` with an ID. Only `context` may be omitted. A result is accepted only for the newest attempt of its step, with a matching digest, a current lease take and outputs `<path>@sha256:<hex>` inside `allowed_paths`. Accepted events are appended by rename in ID order; reruns skip identical files." The same text, shortened, goes into plan 0.1.0 *Behavior*.

**Alternatives.**
- A. Store assignments as `decision.requested`-style events in the packet. That makes them part of history, but it commits a file per attempt and inflates event folders.
- B. Accept stale results as notes for the record. That is easier to audit, but readers could mistake them for accepted work.

**Recommendation.** The proposed rule.

## D7. Independent test pins

**Question.** AG §5 lists what a pin holds. Still open: path, encoding, digest, how the builder receives the pin, the baseline subject, writer checks, refresh, and diagnostics.

**Proposed rule.**

1. **Path:** `<records>/packets/<alias>-<slug>/pins/<pin-ulid>.json`. One file per pin; the newest valid pin is current.
2. **Encoding:** JSON with these fields:

   ```
   {id, work, assignment_digest, attempt, writer: {actor, card_digest}, definition_digest, baseline: {subject, result, failure_id?}, cases: [sorted IDs], tests: [{path, digest}] sorted by path, digest}
   ```

   `digest` is `sha256:` over the RFC 8785 bytes of the record without `digest`.
3. **Event:** `record --pin-tests` appends `evidence.recorded` pointing to the pin, with `producer.source: local`. Pin provenance and CI evidence stay separate (AG §5).
4. **Baseline subject:** the `git-tree` subject (ALG-01) of the commit the definition was approved on.
   - `baseline.result` is `fail` with the expected `failure_id`, or `inconclusive` on a harness failure (AG §5).
   - An `inconclusive` pin is recorded, but `assign` for build refuses `TN-WORK-PIN` in careful and deep lanes.
5. **Writer checks:**
   - The test-writer's result was accepted for the current approved definition digest.
   - Its card's agent definition differs from the builder card's (independence `different-definition`, TS §3.1).
   - Otherwise `TN-WORK-PIN`.
6. **Builder input:** the build assignment's `tests` input is `{name: tests, source: pin:<id>, trust: pinned, hash: <pin digest>}`. In careful and deep lanes, `assign` refuses `TN-WORK-PIN` with no current valid pin.
7. **Refresh:** only a new test-writer attempt, before the build station's first accepted result. A changed approved definition or a changed pinned test file invalidates the pin. After build has started, an invalid pin refuses the next `assign` or `result` with `TN-WORK-PIN`, and the route goes to `fix:tests` in the define loop (a loop-back move to define needs a decision).
8. **Diagnostics:** `TN-WORK-PIN` says "no pin", "baseline inconclusive", "definition changed from {expected} to {actual}" or "test {path} changed".

**Exact text.** AG §5 "Pinned tests" gains the path, field list and digest rule above. Plan 0.1.0 *Behavior*: "`record --pin-tests` writes `pins/<id>.json`, appends `evidence.recorded` and returns its digest; careful and deep build assignments require a current valid pin."

**Alternatives.**
- A. Keep only the newest pin, at `pin.json`. That is simpler, but a refresh loses history.
- B. Store the pin on the evidence store, like CI records. That is stronger provenance, but it needs signing that CP-0020 does not own.

**Recommendation.** The proposed rule.

## D8. Verify and fix loops

**Question.** Only the define and build loops are worked out. Open: verify and fix graphs, repair transitions, evidence wait and retry, what counts as one consecutive failure, the idempotency key for the third-failure escalation, and late evidence.

**Proposed rule.**

```yaml
loop: verify                      # kit/loops/verify.yaml
kind: station
applies: {station: verify, lanes: [quick, careful, deep]}
limits: {rounds: 5}
steps:
  - {id: checks, kind: script, run: "verify --run-checks --local --work {work}"}
  - {id: inspect, kind: agent, card: judge, inputs: [result, card, definition], outputs: [findings], tools: read-only, lanes: [careful, deep]}
  - {id: next, kind: route, on: {advance: done, human-gate: decide, refuse: back}}
  - {id: back, kind: script, run: "move --to build --reason verify-refused"}
  - {id: decide, kind: human_gate, decision: accept-findings, options: [{option: stop, goto: stop}, {option: revise, goto: back}, {option: accept-with-findings, goto: done}]}
```

```yaml
loop: fix                         # kit/loops/fix.yaml
kind: fix
applies: {station: build, lanes: [quick, careful, deep]}
limits: {rounds: 5}
steps:
  - {id: count, kind: set, set: {rounds: +1}, then: repair}
  - {id: repair, kind: agent, card: builder, inputs: [assignment, context, tests, findings], outputs: [result]}
  - {id: checks, kind: script, run: "verify --local --work {work}"}
  - {id: next, kind: route, on: {advance: done, human-gate: stop, refuse: {if: "rounds < limits.rounds", goto: count, else: stop}}}
```

1. **Repair:** `fix:<id>` runs the fix loop's shape for that step: add one round, rerun the creating step with the findings, continue after it (AG §5). In verify, a blocking refusal goes back to build along the pack's `verify → build` loop-back. Build's own loop then repairs.
2. **Evidence wait:** with no CI card for the tested revision, the route waits. It adds no round, counts no failure, and `next` says "wait for the CI card". A forge retry is a new observation (K §2), and each completed observation gets one evaluation.
3. **One failure** is one `gate` event at the same station whose disposition is `blocks`. Advisory refusals (`records`, `advises`) neither count nor reset the count. An `advance` resets it to zero. At `stop.failing_evaluations` (default 3), the gate writes `stop` (TS §3.2), and the executor goes to the `stop` target whatever the route says.
4. **Third-failure escalation:** the key is (work, station, ID of the gate event that met the threshold). A second `escalate` with the same key returns the existing request with `TN-WORK-DUPLICATE`. That gives exactly one escalation.
5. **Late evidence:** evidence for a revision the work has left is recorded (`evidence.recorded`) and used by the next evaluation. It never moves the work by itself and never closes an open escalation; only `decide` or `resolve` does.

**Exact text.** The two loops above go into AG §5 after the build loop, with points 2–5 as one paragraph headed "**Waiting, failures and late evidence.**" The plan's *Proving* stays as written.

**Alternatives.**
- A. Add a new route target `back:<station>` instead of a script step running `move`. It reads more cleanly, but it changes C §14 (protected) and the loop schema.
- B. Count advisory refusals as failures. That matches "observing never sends work back" poorly: observe-mode projects would hit stop thresholds without ever being blocked.

**Recommendation.** The proposed rule.

## D9. Decisions and escalation

**Question.** When do `decide`, `resolve` and `escalate` append a request, and when an accepted decision? Actor and strength checks, conflict targeting, expiry, and how an offline host shows a request while forge writes are out of scope.

**Proposed rule.**

1. **`escalate`** only asks. It appends `work.status {status: blocked}` and `decision.requested {name: escalation, options: [stop, resume, revise], report}`. It writes the report from `kit/templates/escalation.md` to `escalations/<request-id>.md`. The key is in D8.
2. **`decide`** answers an open request. It appends `decision.made` with `proof: {strength: local, via: cli, policy_revision}`. A local answer counts only where the proof table allows it (CI §6): below `verify`, where the Owner may accept their own work (`self_accepted`). Otherwise it refuses `TN-WORK-AUTHORITY`, appends nothing, and prints the forge reply to post (`/tenet approve`, `/tenet pick <n>`).
3. **Actor:** the actor must hold the decision right (TS §6.1). An approval may not come from the change's author (`TN-DEC-SELF-VERIFY`'s rule, raised here as `TN-WORK-AUTHORITY`).
4. **Expiry and staleness:** an expired request, or one whose bound evaluation changed, refuses `TN-WORK-STALE`.
5. **`resolve`** targets one conflict: the set of competing heads in replay. It appends `decision.made` (kind `resolve`, name `resolve-conflict`) whose `prev` lists every head and whose data names the kept event (ALG-05). The same proof rule as `decide` applies. `resolve-conflict` needs `forge-verified` at every level in CI §6, so a local `resolve` is accepted only below `verify`.
6. **Offline host:** requests stay as local events. `status` and MCP `tenet_next` show each open request with its options and the reply command. Posting it on the forge belongs to the runner or the host (CP-0055).

**Exact text.** Plan 0.1.0 *Behavior*: replace "Escalation records a decision request." with "`escalate` appends a blocked status and a decision request with its report; `decide` and `resolve` append an accepted decision only where CI §6 allows local proof, and otherwise refuse and print the forge reply." C §13 (**Proposed, needs Owner approval**): `TN-WORK-AUTHORITY`, `TN-WORK-STALE` (D3).

**Alternatives.**
- A. Let `decide` always append, with weak proof, and let the gate ignore it at `verify`. That keeps history complete, but people see "decided" that does not count.
- B. Leave `decide` and `resolve` out of 0.1.0 and keep answers on the forge only. That drops two exports.

**Recommendation.** The proposed rule.

## D10. Leases and resume

**Question.** Lease scope, owner checks, expiry, renewal, generation and compare-and-set release; what `resume` reconciles; where CP-0020 stops and CP-0055 begins.

**Proposed rule.**

1. **Take:** `lease` appends `lease.taken {owner, expires, strength: advisory, paths?}`. The default is 30 minutes and the maximum is 240. Leaving out `paths` covers the whole work (TS §5).
2. **Generation:** the take's event ID. Assignments record it (D6), and `result` and `release` must name the current take. That is the compare-and-set.
3. **Renewal:** a new take, then release of the old one, in that order. A take whose owner already holds an unexpired take on the same work is a renewal.
4. **Release:** names a take on the same work. It is refused `TN-WORK-AUTHORITY` if the caller is not its owner. Releasing it again returns `TN-WORK-DUPLICATE`.
5. **Overlap:** another owner's lease overlapping `move`, `task done` or `lease` is warned with `TN-WORK-LEASE` (exit 0), because leases are advisory. Only `result` refuses, when its take is no longer current (AG §6: replaced attempts cannot submit).
6. **`resume`'s inventory**, read from the events and `.tenet/runs/<work>/`:
   - assignments with no accepted result: next action "rerun step", same attempt if its inputs are unchanged, otherwise a new attempt;
   - accepted results whose events were partly appended: finish appending, as in D6;
   - pins and local cards: rechecked, with stale ones reported;
   - expired leases: next action "take a lease";
   - open requests: listed.
7. **Boundary:** `resume` never launches a host, pushes, or writes the forge. It reads the runner's receipts in `.tenet/runs/<work>/runner.json` only to report them. Process, push and pull-request receipts belong to CP-0055.

**Exact text.** Plan 0.1.0 *Behavior*: "Lease takes are generations; `result` and `release` need the current take. `resume` finishes partly appended events and reports every other effect with its next action; it never launches a host, pushes or writes the forge (CP-0055)." AG §5: one sentence pointing to D10's rule 2.

**Alternatives.**
- A. A counter generation stored in lease data. It is readable, but two clones could produce the same number; an event ID cannot repeat.
- B. Let `resume` rerun the steps itself. That crosses into host launches, which belong to CP-0055.

**Recommendation.** The proposed rule.

## D11. Host rendering

**Question.** TS §11 lists the AGENTS block, host skills and the MCP entry. Open: supported host destinations, coexisting with install's managed block, capability table output, idempotent rendering, and how `skill list` handles project overrides.

**Proposed rule.**

1. **One managed block:** `build --target agents-md` regenerates the same `AGENTS.md` block that `init` manages, between the same markers and recorded in the same `.tenet/manifest.json` entry. `src/install/` calls `src/bindings/agents-md.ts` (D4), so the two can never differ.
   - If the block was edited by hand, `build` refuses `TN-KIT-EDITED` and names `tenet upgrade --force`.
   - It never writes outside the block.
2. **Hosts:** only the hosts in the install manifest (C §10: `claude`, `cursor`, `copilot`, `vscode`, from `init --host` or detection). There are no new hosts in CP-0020.
   - Skills go to the open agent-skills folder each host reads.
   - The MCP entry goes into each host's MCP config, both as already mapped by install.
   - The mapping table is non-normative (R-003).
3. **Capability table:** `build --json` returns `capabilities: [{host, capability, level: enforced | declared | none}]`. Its capabilities are those of AG §6 that apply to a host binding. It feeds CI §7.
4. **Idempotent:** output that is byte-identical to the file goes into `unchanged` and is not rewritten. `build --check` writes nothing and exits 1 when any file would change (generated drift, TS §10).
5. **`skill list`:** lists kit skills and project skills in `.tenet/skills/<name>/`. A project skill with a kit skill's name is shown with `overrides: <kit digest>`. It is used only if `tenet check`'s pinned-skill rule passes. `--host` limits the list to what that host receives.

**Exact text.** Plan 0.1.0 *Behavior*: "`build --target agents-md` regenerates install's managed block and the hosts' skill and MCP files, idempotently, and returns the capability table; `--check` reports drift." *Out of scope* stays as written.

**Alternatives.**
- A. Give `build` its own block, separate from install's. Two owners of one file would conflict on upgrade.
- B. Render for every known host whether installed or not. That writes files for tools the project does not use.

**Recommendation.** The proposed rule.

## D12. Criteria input (found after the preflight)

**Question.** CP-0022 (#144, a01bd0a) ships `kit/criteria/careful-build.json` as a template. The shaper writes a criteria record for each work, and the judge reads it. AG §5's step inputs and outputs (`intake`, `context`, `definition`, `assignment`, `result`, `card`, `findings`, `tests`) have no name for it, and the worked build loop's `inspect` step does not pass it. The judge would have nothing to read.

**Proposed rule.** Add `criteria` to AG §5's inputs and outputs. The `define` loop's `shape` step outputs `[definition, criteria]`. The `build` and `verify` loops' judge steps take `criteria` as an input. The criteria record lives at `packets/<alias>-<slug>/criteria.json`, as in this repository's CP-0022 instance. Its input `source` is that path, and its `hash` is SHA-256 of the file. `assign` refuses `TN-WORK-STALE` when the record's `work` is not the assigned work.

**Exact text.** In AG §5:
- Inputs: add `criteria`.
- Outputs: add `criteria`.
- Define loop: `shape` gets `outputs: [definition, criteria]`.
- Build loop: `inspect` gets `inputs: [result, card, criteria]`.
- Verify loop (D8): `inspect` gets `inputs: [result, card, definition, criteria]`.

**Alternatives.**
- A. Fold the criteria into `definition`. That needs no new name, but the judge then has to parse the definition for a JSON record that has its own schema.
- B. Have the judge read `kit/criteria/` directly. Then it reads the template, not the instance bound to the work.

**Recommendation.** The proposed rule. If the Owner approves it, the C §14 loop schema needs no change, because input names are pack data.

## D13. Exports the runner needs (from CP-0055 E2 and E3)

**Question.** The CP-0055 preflight (branch `sonnet/cp-0055-contract`) found two gaps that CP-0020 must fill:
- The runner reads `tenet_next`, an MCP tool, while it may import only the SDK.
- CP-0020 has no command that appends `run.*` events.

**Proposed rule.**
- Add a read-only `next [<work>]` command. Its result is `{next_actions}`, the same as MCP `tenet_next`; both call one function in `src/work/`.
- Add `record --run <file>`, which validates one `run.*` event's `data` and appends it to the packet's `events/`. A quick change keeps run events in `.tenet/runs/pr-<n>/events/`.
- Neither stores transcripts or secrets (R-107).

**Exact text.**
- Plan 0.1.0, CP-0020 *Exports*: add `next` after `status`.
- *Behavior*: add "`next` is read-only and returns MCP `tenet_next`'s `next_actions`. `record --run <file>` appends one `run.*` event."
- C §8 (**Proposed, needs Owner approval**): add `next` to the 0.1.0 work row, with its result.

**Alternatives.** See CP-0055 E2 and E3 (an MCP client in the runner, or the runner writing event files itself).

**Recommendation.** The proposed rule. Approve it together with CP-0055 E2 and E3.

---

## Revision 2 (after GPT's cross-review)

GPT reviewed head `8580738` and marked every item blocked. For each item below:
- **Resolved** means I changed the rule as GPT asked, or in a way that removes the problem.
- **Disagree** gives my reason. The Owner decides.

The whole set still waits for the Owner, item by item.

**Where the approved text lives.** GPT asked that approved rules sit in the merged sections, or that every affected field link to the approved record.
- A new spec part (for example `tech-spec/work-commands.md`) would need a `tenet.yaml` `specs.documents` entry. Only the Owner edits `tenet.yaml`.
- So I propose: when the Owner approves, they record a ledger entry citing this file at its commit.
- The CP-0020 contract's *Exports*, *Behavior* and *Edge cases* and contracts §8 each link to the D-item they rely on. This branch now does that.
- Alternative: the Owner adds `work-commands.md` to `tenet.yaml` and the forms move there from §8. **Proposed, needs Owner approval**, because it changes what §8 points to.

### R2-D1. Local verification

**Resolved.**
1. **Order.** In the runner and in host-driven mode alike, the accepted result is committed *before* local checks. The runner commits with `Tenet-Agent` (AG §6 step 2); a person commits by hand.
2. **Refusal.** `verify --local --work <work>` refuses `TN-WORK-STALE` when tracked files differ from `HEAD`. Then the tested snapshot is always a commit, and no dirty-tree digest is needed.
3. **Card file.** `.tenet/runs/<work>/card.json` is `{schema_version: 1, work, result: {id, digest}, tested_revision, subject, card}`.
   - `result` is the newest accepted result's ID and its RFC 8785 digest.
   - `tested_revision` is the full `HEAD` commit ID.
   - `subject` is the ALG-01 `git-tree` subject of that commit.
   - `card` is the existing preview card (C §5).
4. **`written`** is the sorted list of repository-relative paths the command wrote. It is `[".tenet/runs/<work>/card.json"]`, or `[]` without `--work`.
5. **Release label.** C §8 says "`--local` in 0.1.1", which is the npm 0.1.1 point release of alpha.0, not a later standard milestone. The row should read "(`--local` in npm 0.1.1; `--work` in 0.1.0)". **Proposed, needs Owner approval.**

### R2-D2. Close and move

**Partly resolved; one point of disagreement.**

1. **Pinned sources.** `close` reads:
   - the packet's events at `HEAD`, through TS §5 "Reading events", pinned to that revision;
   - the local copy of `refs/tenet/records` as it already is. `close` never fetches (R-080). `board --fetch` or the runner fetches.
2. **One writer.** `tenet close` is the only writer of `work.closed` in every mode. The idempotency key is the work's ULID: a second `close` returns the existing event with `TN-WORK-DUPLICATE` and appends nothing.
   - **Disagree with recorder-owned native closure.** CI §3 (protected) says the forge's `closed` delivery causes "no state change", and alpha.0 closed-unmerged pull requests "stop at their last evaluation". A recorder that writes `work.closed` would need a protected CI §3 change. I keep `close` local and list recorder-owned closure as alternative C, which needs the Owner to change CI §3.
3. **Endpoints**, from recorded `gate` events at the pinned revision:
   - `integrated` needs the latest `integrate` gate with verdict `advance`.
   - `checked` needs the latest `verify` gate with verdict `advance` and no `integrate` gate.
   - If the deciding gate is `pending-evidence`, or there is none yet, `close` refuses `TN-WORK-STALE` ("evaluation pending"). A pending evaluation never becomes a terminal endpoint.
   - `implemented-unverified` needs every task done (the build exit) plus a `close-work` decision that chooses it. Missing proof becomes terminal only by that explicit decision.
4. **Cancel and supersede** are legal from any station before `integrate`. `close-work` is a `choose` decision whose subject is the work's current `git-tree` subject and whose target is the work's ULID.
   - CI §6 has no row for it. I propose `close-work` at `forge-verified`, with the below-`verify` self-acceptance of CI §6. **Proposed, needs Owner approval (CI §6 row).**
5. **Forge edges**, aligned with CI §3. The minimal pack maps:
   - `ready_for_review` to `→ verify`;
   - merge to `verify → integrate`;
   - `converted_to_draft` to Define. The minimal pack has no edge into Define from build or verify, so it stays an observation, as CI §3 already says.

   While the work has a pull request, a local `move` along `→ verify` or `verify → integrate` refuses `TN-WORK-EDGE`. Order of checks: first, if replay already shows the work at the target station, return `TN-WORK-DUPLICATE` (exit 0); only then refuse a forge edge.

### R2-D3. Command forms and results

**Resolved.**
1. **Work selector.** It is always `--work <work>`, never a positional argument, so `task done <task-id>` and `release <lease-id>` read unambiguously. When it is omitted, use the checked-out `tenet/<alias>-<slug>` branch, or refuse `TN-USAGE-WORK`.
2. **Shared result.** `{work: {alias, id, station, status, lane, endpoint} | null, events: [string], next: {who, action, command} | null}`.
   - `who` matches the kernel's `next.who` (kernel §1 projection, lower-case actions). `actor` is dropped.
   - `lane` and `endpoint` are `null` when unknown. `next` is `null` only for closed work.
   - `events` lists the IDs appended, in append (ULID) order; it is `[]` when nothing was written.
   - An exact duplicate returns `events: []` and a `TN-WORK-DUPLICATE` finding naming the existing event ID.
   - Quick `new` returns `work: null`, `events: []` and `next: {who: "person", action: "open-pull-request", command: null}`. Tenet names no forge tool (R-003).
   - A quick pull-request selector (`pr-<n>`) is accepted only by `record --run`, `status`, `next` and `inspect`; every other work command refuses `TN-USAGE-WORK` before a local write and points to the pull request. `decide` prints the forge reply to post.
3. **Messages and fixes for the new codes** (**Proposed, needs Owner approval**, C §13 and messages §2):

| Code | Exit, severity | Message | Fix |
|---|---|---|---|
| `TN-USAGE-WORK` | 2, error | No work selected and the current branch is not a work branch. | Pass `--work <alias>`, or switch to the work's branch. |
| `TN-WORK-EXISTS` | 4, error | Branch {branch} exists but holds no creation intent or packet for {alias}. | Choose another title, or delete the stray branch. |
| `TN-WORK-EDGE` | 4, error | {from} → {to} is not a legal local move for {work}: {reason}. | {forge action}, or move along a loop-back the pack lists. |
| `TN-WORK-STALE` | 4, error | {what} changed since {when}: expected {expected}, found {actual}. | Re-run `tenet assign` (or the named step) on the current state. |
| `TN-WORK-ATTEMPT` | 4, error | Result is for attempt {actual} of {station}/{step}; the newest is {expected}. | Discard this result; the newer attempt owns the step. |
| `TN-WORK-PIN` | 4, error | Independent test pin for {work}: {reason}. | Have the test writer pin again before build, or escalate. |
| `TN-WORK-AUTHORITY` | 4, error | {actor} cannot {action} here: {reason}. | Ask {who} to post {forge reply}. |
| `TN-WORK-DUPLICATE` | 0, warning | Already recorded as {event}; nothing new was written. | None needed. |
| `TN-WORK-LEASE` | 0, warning | {owner} holds a lease on {paths} until {expires}. | Coordinate with {owner}, or wait for the lease to end. |

### R2-D4. Architecture

**Resolved.**
- **`next` projection.** The shared `next` projection lives in `src/views/next.ts`. `src/mcp/` may already import `views`, so MCP `tenet_next` and CLI `next` call the same function with no new dependency for MCP.
- **Dependency table.**
  - `src/work/` may import `types`, `core`, `policy`, `specs`, `context`, `reports`, `kernel`, `verify`, `views`.
  - `src/bindings/` may import `types`, `core`, `policy`.
- **SDK surface, pinned.** `src/sdk.ts` exports one named function per work command:
  - `workNew`, `workMove`, `workStatus`, `workNext`, `taskDone`, `workClose`, `workResume`, `workDecide`, `workResolve`, `workEscalate`, `workLease`, `workRelease`, `workAssign`, `workResult`, `workInspect`, `recordPinTests`, `recordRun`, `skillList`, `buildAgentsMd`.
  - Each takes `{cwd, stdin, stdout, now}` plus its options and returns the command's `result`.
  - The runner calls these, not `run`.

### R2-D5. Work creation and tasks

**Resolved.**
1. **Inputs.**
   - `new --title <text> --type <type> --work-type <work-type> [--lane quick|careful|deep] [--base <branch>] [--parent <work>]`.
   - `--type` is the record `type` from `packet.json`'s enum. `--work-type` is the pack's `work_types[]` entry. The two stay separate.
   - `--base` defaults to the branch `origin/HEAD` names. If that is unset, `new` refuses `TN-USAGE-WORK` and asks for `--base`.
2. **Creation intent.** Before any branch change, `new` writes `.tenet/runs/new/<ulid>.json` with `{ulid, alias, slug, title, type, work_type, lane, base, base_commit, branch}`.
   - The branch is created at `base_commit`.
   - A rerun with the same title, type, work type and base reuses that intent: same ULID, same branch. It writes the packet if the packet is missing.
   - A branch that exists without a matching intent or packet refuses `TN-WORK-EXISTS`.
   - The intent is deleted after the staging rename succeeds.
3. **Quick lane.** `new --lane quick` writes nothing and returns the quick result (R2-D3).
4. **Tasks.**
   - `tasks.yaml` is `{tasks: [{id, text}]}` with `id` matching `^T-[0-9]+$`, unique in the file.
   - `task done` appends `work.changed` with `data: {tasks_done: [<id>]}`. This is the "tasks done" field TS §5 lists.

### R2-D6. Assign and result

**Resolved.**
1. **Attempt key.** It is (work, station, step, attempt), so Build's and Verify's `inspect` steps no longer collide.
   - Assignment path: `.tenet/runs/<work>/assignments/<station>-<step>-<attempt>.json`.
   - The merged assignment record already has `station`, so the schema is unchanged and `step` stays the step ID.
2. **Assignment receipt.** The lease link and the trust check go in a separate receipt, `…/<station>-<step>-<attempt>.receipt.json`, not in the assignment:
   - `{assignment_digest, fence, actor, card: {name, digest}, inputs: [{name, hash}], checked_at}`.
   - Before writing it, `assign` runs the R-105 pre-dispatch check:
     - the card passes `agent check`;
     - the step's `tools` are no wider than the card's;
     - each input's `trust` is a value the pack defines;
     - each input's hash matches the bytes it names.
3. **Retries.** If the same inputs hash the same, `assign` returns the existing assignment, which is canonical. Any changed input makes a new attempt.
4. **Proposed events.**
   - A result may propose only `claim.stated`, `work.changed` (tasks done) and `evidence.recorded`.
   - Tenet sets `id`, `prev` (the heads at acceptance), `by` (the assignment's actor) and `time`. The result supplies only `type` and `data`.
5. **Acceptance journal.** Before any append, `result` writes `.tenet/runs/<work>/journal/<result-digest>.json` by temp file and rename. It holds the whole event set with final IDs and bytes.
   - It then checks every ID for a conflict, and appends files in ID order.
   - A journal on disk means "acceptance in progress". `resume` finishes it (R2-D10).
   - Readers read events from a pinned commit (TS §5). Uncommitted event files are advisory, so a half-published set is never read as history.
6. **Waits and gate events.**
   - A missing result or receipt makes the runner wait without a new attempt (AG §5). That is an executor rule; C §14 only validates loop shape.
   - Refusals for staleness, attempt or fence happen before the gate runs, and write no `gate` event.
   - A result the gate refuses writes the `gate` event, as TS §4 requires of every evaluation.
7. **Fixture.** `test/work/duplicate-result/` gains a case that kills `result` after the journal and after one of three appends. It checks that `resume` produces the same three event files byte for byte.

### R2-D7. Independent test pins

**Resolved.**
1. **Approval.** The pin records `definition_approval`: the `decision.made` event that approved the definition. Its `definition_digest` must equal the digest that approval bound.
2. **Baseline.** The baseline is an explicit rule: the ALG-01 subject of the merge base of the work branch and its `base` (R2-D5), at the time the pin is made, which is the code without the change. The pinned tests must fail there with the expected `failure_id` for each mapped case, or the pin is `inconclusive` (AG §5).
3. **Checks.**
   - The mapped cases must be a subset of the definition's acceptance case IDs.
   - Independence is checked against the *actual* builder card when `assign` writes the build assignment, not when the pin is made.
4. **Current pin.** The newest pin whose writer attempt was accepted and whose `definition_approval` is still the latest approval.
   - Pin ID = SHA-256 of (`assignment_digest`, `definition_digest`), so rerunning `record --pin-tests` returns the same pin and appends no second `evidence.recorded`.
5. **After build has started**, an invalid pin refuses the next build `assign` with `TN-WORK-PIN`. The build loop then goes to `stop`, and `escalate` asks the Owner. The minimal pack has no `build → define` loop-back, and C §14 allows `fix:<id>` only to an earlier step in the same loop, so there is no automatic route back.
   - Alternative: add a `build → define` loop-back to the minimal pack (a kit change).
   - Pin history is kept.

### R2-D8. Verify and fix loops

**Resolved.**
1. **YAML.** Every `run:` value that contains `{` is quoted, for example `run: "verify --local --work {work}"`. This applies in the build and fix loops on this branch.
2. **Verify loop:**

   ```yaml
   steps:
     - {id: checks, kind: script, run: "verify --run-checks --local --work {work}"}
     - {id: inspect, kind: agent, card: judge, inputs: [result, card, definition, criteria], outputs: [findings], tools: read-only, lanes: [careful, deep]}
     - {id: next, kind: route, on: {advance: done, human-gate: decide, refuse: back}}
     - {id: decide, kind: human_gate, decision: accept-findings, options: [{option: stop, goto: stop}, {option: revise, goto: back}, {option: accept-with-findings, goto: done}]}
     - {id: back, kind: script, run: "move --to build --reason verify-refused"}
   ```

   `back` is last. **New executor rule** (AG §5): a loop ends after its last step, and the executor then runs the loop for the work's current station. That is Build, after the loop-back.
3. **Quick repair.** `tests` is required only where the lane requires a pin (careful, deep). In quick it is omitted, like `context`, and the fix loop runs on `assignment`, `context` and `findings`.
4. **CI card.** Verify's route evaluates only once the CI card for the exact tested revision exists. Before that it waits (R2-D13 says how `next` reports it).
5. **Late evidence** is recorded. It supports a new evaluation only if its subject and evaluation basis match that evaluation (TS §4, kernel §2). Otherwise it stays visible and has no effect.
6. **Counting.**
   - Evaluations are deduplicated first, by (work, station, tested subject, policy revision).
   - A failure is a distinct evaluation whose disposition is `blocks`.
   - The count resets only on a distinct evaluation whose ALG-07 *verdict* is `advance`.
   - An advisory refusal (verdict refuse, disposition records or advises) goes down the `advance` route edge (C §14), but neither counts nor resets.
   - The third failure meets `stop.failing_evaluations`, and the escalation key is in R2-D9.

### R2-D9. Decisions and escalation

**Resolved.**
1. **`decide` answers locally only where local proof suffices:**
   - a decision whose pack entry says `proof: local` (none in the minimal pack);
   - below `verify`, the Owner's self-acceptance of an `approve` or `waive` named in CI §6, recorded with `proof.self_accepted: true`, exactly as CI §6 allows.

   Everything else refuses `TN-WORK-AUTHORITY` and prints the forge reply. The author rule is now one rule: at `verify` and above an author may not approve their own change; below `verify` the Owner may, marked `self_accepted`.
2. **`resolve` never decides locally.** `resolve-conflict` needs `forge-verified` at every level (CI §6).
   - `resolve --work <w> --keep <event>` appends a `decision.requested` (name `resolve-conflict`) whose data names the conflict key and the kept event.
   - The conflict key is the SHA-256 of the sorted IDs of the competing heads.
   - It prints the reply to post. The recorder presents the request and accepts the reply (R-080).
3. **Escalation key.** `escalation:<work>:<station>:<trigger>`, where `trigger` is the gate event that met the threshold, or `manual:<ulid>` for a person's `escalate`.
   - Order: the report file `escalations/<key-hash>.md` first, then `work.status` and `decision.requested`, both carrying the key.
   - `resume` finishes a half-written escalation from the report.
   - A second `escalate` with the same key returns `TN-WORK-DUPLICATE`.

### R2-D10. Leases and resume

**Resolved.**
1. **Fence.** The fence is separate from expiry. When an attempt starts, its receipt records `fence`: the ID of the lease take current at that moment.
   - A renewal is a new take whose data carries `renews: <take>` and `fence: <same fence>`.
   - `result` checks that a current take with that fence exists. Renewal never makes a running assignment stale.
   - A new fence appears only when someone *else* takes over.
2. **Event data change.** The two data keys `renews` and `fence` change `event.json`'s `lease.taken` data. That is a kit schema change (CP-0049's file). If the Owner prefers no schema change, they become `x-renews` and `x-fence`.
3. **Release** names a take ID and is allowed for that take's owner, current or superseded. Takes stay independent until released or expired (TS §5).
4. **Lock.** Lease, assign and result serialize their read-check-append on `.tenet/runs/<work>/lock`, created exclusively and removed afterwards. This is local only; no cross-clone exclusivity is claimed (R-037).
5. **Absent or expired.**
   - With no take, assign records `fence: null`, and `result` accepts only while no other owner has taken a lease since.
   - With an expired fence, `result` refuses `TN-WORK-STALE` unless a renewal carries that fence.
   - At `assign`, another owner's unexpired lease is a `TN-WORK-LEASE` warning, not a refusal. Only `result` fences.
6. **`resume`** processes acceptance journals (R2-D6) and half-written escalations (R2-D9) first, then reports everything else as in D10, reading the runner's receipts at the path in R3-D10.

### R2-D11. Host rendering

**Resolved.**
1. **Hosts.** The merged manifest records created paths, blocks and keys, not hosts. `build` derives a host only from managed entries the manifest already records, mapping each known host's file or key path to its host ID.
   - It updates only those entries. It never adds a host, and never touches a key or file the manifest does not list, so user and profile settings stay untouched.
2. **Collisions.** A destination file that exists but is not managed is a collision. `build` leaves it, lists it in `collisions`, and exits 1 under `--check`.
3. **Manifest.** Each rewritten managed entry gets its new digest in `.tenet/manifest.json`, written once, last, by temp file and rename.
4. **Capabilities.** These are the binding's own names, independent of the runner: `instructions` (the AGENTS block), `skills`, `mcp` and `protected-write-refusal` (`none` in 0.1.0). Each is `enforced`, `declared` or `none`.
5. **Result.** `{wrote, unchanged, collisions, capabilities}`.
6. **Effective skill.** For each name: a project skill in `.tenet/skills/<name>/` whose digest passes `tenet check`'s pinned-skills rule; otherwise the kit skill, with a finding.

### R2-D12. Criteria

**Resolved.**
1. **Validation.** `criteria.json` validates against `kit/schemas/criteria.json`. Its `implements` must equal the definition's requirement IDs.
2. **Binding.** The `approve-definition` request binds both the definition digest and the criteria digest, so approval covers both.
3. **Judge assignment.** The `criteria` input's hash must equal the approved criteria digest. Otherwise `TN-WORK-STALE` names the drift.
4. **Quick.** Quick has no judge step (lanes careful and deep), and so no criteria.

### R2-D13. `next` and `record --run`

**Resolved.**
1. **`next --work <w>`** reads `HEAD` and the local `refs/tenet/records`, never fetching. It returns:

   ```
   {records_revision, work, next_actions: [{who, action, command, request?: {id, name, options, evaluation, expires}, card?: {evaluation, tested_revision, run, attempt, conclusion, locator}}]}
   ```

   - `records_revision` is the commit of the local records ref, or `null`.
   - `card` is included only for the evaluation matching the work's newest tested revision.
   - A card for another revision is reported as superseded (`action: ci/wait-for-evidence`).
   - MCP `tenet_next` returns the same object.
2. **`record --run <file>`.** The file is a typed request:

   ```
   {schema_version: 1, type: run.started | run.steered | run.ended, work, by, run_id, seq, data}
   ```

   - The retry key is (work, run_id, type, seq). A repeat returns `TN-WORK-DUPLICATE`.
   - `data` keys come from a fixed list: actor chain, environment, usage, cost with status, subrun summaries.
   - `run_id` and the actor chain's card are 1-256 character ASCII identifiers matching `[A-Za-z0-9](?:[A-Za-z0-9_.:@/+-]{0,255})`; `recovery_action` is 1-256 Unicode code points with no C0, DEL or C1 control codes.
   - `environment.host_version` is `unknown` when no version is available, including for `command`, or exact `MAJOR.MINOR.PATCH`; `environment.usd_cap` is `declared`, `unenforced`, or `null` when no cap is configured.
   - `cost.unit` is `null` or bounded, control-free, non-secret text; `cost.basis` and each subrun `step` use the same identifier grammar as `run_id`. A subrun has a positive integer `attempt` and a `sha256:` digest over `assignment_digest`; at most 64 summaries are recorded.
   - `transcript` is refused outright, which resolves the conflict with CP-0055 E11: any transcript pointer stays in local runner metadata only, never in an event.
   - A quick change keeps its events in `.tenet/runs/pr-<n>/events/`; only local `status`, `next` and `inspect` read them. `record --run` may append them; every other work command refuses before a local write.

## Revision 3 (after the drafter's self-check)

The self-check on this pull request found five defects in Revision 2. These rules replace the parts they name. They are proposals like the rest.

### R3-D1. Local verification (replaces D1's command and R2-D1's loop text)

The shipped pack check (`src/specs/pack-loops.ts`) accepts a step that takes `card` only after a `script` step that runs `verify` with `--run-checks`. The check is right and stays unchanged.

1. The loop command is `verify --run-checks --local --work <work>`.
2. `--local --run-checks` means the same local run as `--local`: no CI event file, no network, and the same preview card. `--run-checks` without `--local` stays CI only. `--bundle` and `--record` never combine with `--local`.
3. The verify loop gets its own `checks` step before `inspect`, so the judge there also reads a card for the current `HEAD`.
4. CP-0020's build makes `src/commands/verify.ts` accept the pair. No existing test refuses it.

C §8 changes with this (**Proposed, needs Owner approval**). Alternative: change the pack check to accept `verify --local`; that edits a shipped CP-0049 rule and its tests, so it is not recommended.

### R3-D4. When the architecture rows land (replaces D4's timing)

`test/architecture.test.ts` compares TS §1's table with the map it enforces. The rows for `src/work/`, `src/bindings/` and the `next` projection in `src/views/` therefore go into TS §1 and into that map in the same pull request, CP-0020's build. This pull request leaves TS §1 unchanged.

### R3-D5. The work branch stays checked out (adds to R2-D5)

`new` leaves the work branch checked out in the checkout that ran it, and nothing checks the branch out a second time. A runner therefore runs `new` inside its own worktree, and for a work made by hand it waits until the person has committed and switched their checkout away (CP-0055 R3-E8).

### R3-D10. Runner receipts (replaces the path in D10 rule 7)

The runner's reservation and receipts for a work are `.tenet/runner/works/<work>.json`, outside `.tenet/runs/<work>/`, which holds Tenet's own files and the runner's worktree. `resume` only reads them to report.
