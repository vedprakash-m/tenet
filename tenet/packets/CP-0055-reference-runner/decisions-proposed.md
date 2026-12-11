# CP-0055 proposed decisions

These answer the 13 rows in [preflight.md](preflight.md). Each item gives the rule I recommend, where its text goes, one or two alternatives, and the recommendation. The Owner approves or changes them item by item. Nothing here takes effect until the Owner approves it.

Drafted by the independent reviewer (Sonnet). The reviewer will later review CP-0055's build against the text the Owner approves, not against this draft.

Short names: AG is [agents](../../specs/tech-spec/agents.md), TS the [tech spec](../../specs/tech-spec.md), C [contracts](../../specs/tech-spec/contracts.md), PRD the [tooling requirements](../../specs/prd/tooling.md). Changes to C §§8 and 13 and to [CI §6](../../specs/tech-spec/ci.md#6-decisions-and-proof) are **Proposed, needs Owner approval**. PRD R-080 and R-041 are L1 changes and are **Proposed, needs Owner approval** by the Owner as document owner (R-209).

**Revision 2** answers GPT's cross-review and wins where it differs from E1–E13: see [Revision 2](#revision-2-after-gpts-cross-review). [Revision 3](#revision-3-after-the-drafters-self-check), at the end of this file, wins over both.

Some items depend on [CP-0020's proposals](../CP-0020-host-bindings/decisions-proposed.md). This pull request is built on those settled branch paths. Where they do, the item names the CP-0020 decision. If the Owner changes that decision, the item follows the approved text.

## How to approve

Answer each item with *approve*, *approve with change: …*, *take alternative A/B*, or *defer*. E1 and E3 change what other packets own; please settle those first.

| Item | Topic | Recommendation | Touches |
|---|---|---|---|
| E1 | Network use | Add the runner to R-080 by name, using only the user's own `git` and `gh` | PRD R-080 (L1) |
| E2 | Reading state | Add a `next` command and SDK function; the card comes from the records ref | plan CP-0020 and CP-0055, C §8 (protected) |
| E3 | Run records | `record --run` appends `run.*`; quick changes keep them local | plan CP-0020 and CP-0055, C §8 (protected) |
| E4 | Command shape | `start <work>…`; `--until` stops at a named point; exits from C §13 | plan, AG §6 |
| E5 | Adapter contract | The runner owns worktrees; add `tool_isolation`; list cost statuses | PRD R-041 (L1), AG §6 |
| E6 | Selection and proving | No silent fallback; untested versions need `--allow-untested` | plan, AG §6 |
| E7 | Configuration and budget | Local `.tenet/runner.yaml`, not committed | AG §6 |
| E8 | Draft and approval | The runner commits the packet; the recorder asks | AG §6 |
| E9 | Leases and takeover | Take over only after expiry and a confirmed-dead process | AG §6 |
| E10 | Process identity | `{pid, started_at}` read through platform tools | AG §6 |
| E11 | Local files | Logs in `.tenet/runs/<work>/logs/`, kept 14 days; opt-in flag | AG §6, PRD R-107 unchanged |
| E12 | Package | CP-0055 makes the package packable; CP-0024 publishes it | plan |
| E13 | Real-sandbox proving | The public sandbox, a `bots[]` identity, the Owner runs it | plan |

---

## E1. Network use

**Question.** R-080 lists every network use of Tenet's tooling, and the runner is not in it. Yet the runner must push, open and ready pull requests, and wait for approvals and the CI card.

**Proposed rule.** The runner is Tenet tooling and is named in R-080. Its only network use goes through the user's own `git` and `gh` processes, with the user's own sign-in:
- pushing the work's branch;
- creating, readying and reading its pull request;
- fetching the records ref;
- reading the pull request's checks.

It never reads or stores credentials (AG §6). It never posts decisions or approval requests; the recorder posts those (R-080). Adapters launch the user's agent host, which makes its own network calls; those are the host's, not the runner's (R-224).

**Exact text.** PRD R-080, after "writing the evidence store.", add: "The optional reference runner (R-224) uses the network only through the user's own `git` and `gh`: pushing the work's branch, creating, readying and reading its pull request, fetching the records ref, and reading the pull request's checks; the agent host it launches makes its own calls."

**Alternatives.**
- A. Treat the runner as outside "Tenet's tooling" because it is a separate package. That is simpler to write, but users would read R-080 as a promise about everything Tenet ships.
- B. Have the runner call the forge's HTTP API itself. That would need it to read a token, which AG §6 forbids.

**Recommendation.** The proposed rule.

## E2. Reading state

**Question.** The runner "reads `tenet_next`", which is an MCP tool, while the runner may import only the published SDK. Where does it read the next action, open requests and the CI card?

**Proposed rule.**
1. CP-0020 adds a read-only `next [<work>]` command and a matching SDK function. Its result is the same `next_actions` that MCP `tenet_next` returns; both call one function in `src/work/`.
2. The runner calls `next` in-process through the SDK's `run` (already exported), with `cwd` set to the work's worktree.
3. The CI card comes from the records ref. The runner first runs `git fetch` on `refs/tenet/records` (E1), then reads it through `next`. It never parses the forge's check-run text.

**Exact text.**
- Plan 0.1.0, CP-0020 *Exports*: add "`next`" after "`status`".
- C §8, 0.1.0 work command row (**PROTECTED – needs Owner approval**): add `next`; its result is `{next_actions}`, as MCP `tenet_next`, and it writes nothing.
- AG §6 step 1: replace "then read `tenet_next`" with "then read `tenet next` (the SDK's `next`, which `tenet_next` also uses)".

**Alternatives.**
- A. The runner starts `tenet mcp` and talks JSON-RPC to it. That works with no new command, but it adds a process and a protocol for something one function call does.
- B. The runner reads the checks with `gh pr checks`. That is faster to show the card, but it trusts a forge display that the recorder has not yet bound to the evaluation.

**Recommendation.** The proposed rule.

## E3. Run records

**Question.** Who appends `run.started`, `run.steered` and `run.ended`, and where do they go for a quick change, which has no packet folder?

**Proposed rule.**
1. CP-0020's `record` gains `--run <file>`. The file holds one `run.*` event's `data`: actor chain runner → adapter → card, environment, usage, and cost with its status. `record` validates it, appends the event to the packet's `events/`, and returns the shared result (CP-0020 D3).
2. It never stores transcripts or secrets (R-107). It refuses a `data` field named `transcript` unless the run was started with `--keep-transcripts` (E11).
3. For a quick change (`pr-<n>`, no folder), run events stay in `.tenet/runs/pr-<n>/events/` and are not committed. The recorder owns `works/pr-<n>/` on the records ref (TS §3). The board shows them only locally.

**Exact text.**
- Plan 0.1.0, CP-0020 *Behavior*: add "`record --run <file>` appends one `run.*` event."
- C §8, 0.1.0 work command row (**PROTECTED – needs Owner approval**): note "`record --pin-tests`, `record --run <file>`".
- AG §6, after "Each step records `run.started`/`run.ended`": "through `tenet record --run`; a quick change keeps them in `.tenet/runs/pr-<n>/events/`".

**Alternatives.**
- A. The runner writes event files itself through SDK helpers. That skips validation that every other writer gets.
- B. Keep all run events local, never in the packet. That is simpler, but the board could not show usage and cost for careful work.

**Recommendation.** The proposed rule.

## E4. Command shape

**Question.** `start <work>` takes one item but `--parallel <n>` means several. What does each `--until` value mean, and what are the exits?

**Proposed rule.**

| Form | Meaning |
|---|---|
| `tenet-runner start <work>… [--adapter <name>] [--until approval\|pull-request\|done] [--parallel <n>] [--allow-untested] [--keep-transcripts]` | Works each named item; at most `n` at once (default 1), one attempt per item |
| `--until approval` | Exit 0 once a person's decision is the next action (the definition approval in careful work) |
| `--until pull-request` | Exit 0 once the accepted candidate is pushed and its pull request is ready for review |
| `--until done` (default) | Keep polling until the work closes, a stop threshold escalates, or a human gate is reached and no one answers within the poll limit |
| `status <work>` | `{work, phase, attempt, step, recovery_action, lease}` |
| `stop <work>` | Cancel, confirm exit, keep files; result `{stopped, confirmed, kept_files}` |
| `doctor` | `{adapters: [{name, version, tested, capabilities}], bots_hint}` |

Exits follow C §13: 0 when it stopped where `--until` asked, 1 on a stop threshold or escalation, 2 on usage, 3 when a named adapter or `git`/`gh` is missing, 4 on a policy refusal from `tenet`. `--json` uses the standard envelope (C §8).

**Exact text.** Replace plan 0.1.0 CP-0055 *Exports* with the first row's form plus `status`, `stop`, `doctor` and the AG §6 interface. AG §6 gains the table.

**Alternatives.**
- A. Keep `start <work>` for one item and drop `--parallel` until M3. That is simpler, but it removes an option the plan exports.
- B. `start --all` picks every ready item. Choosing work is the person's job in 0.1.0 (R-224: no scheduler).

**Recommendation.** The proposed rule.

## E5. Adapter contract

**Question.** R-041 lists "workspaces", but AG §6 has no workspace function. The Copilot adapter "reports isolation `none`", but `capabilities()` has no isolation key. The cost `status` values are not listed.

**Proposed rule.**
1. **Workspaces:** in 0.1.0 the runner owns worktrees (AG §6 step 2) and passes `workdir` to `start`. A workspace function in the adapter waits for M3 engine adapters.
2. **Isolation:** add `tool_isolation` to `capabilities()`. It means only the tools the card grants are loaded, including MCP servers.
   - Claude Code: `declared` (tools restricted by flag, L-0030).
   - Copilot CLI: `enforced` if the adapter can turn off the user's MCP servers on that version, otherwise `none`.
   - `command`: `none`.
3. **Cost status:** `known` (the host reported it), `estimated` (computed from usage by a published rate), or `unknown`. `unit` is a free string, for example `USD` or `premium-request`.

**Exact text.**
- PRD R-041 (L1): change "start, status, cancel, usage and workspaces (0.1.0, used by the reference runner)" to "start, status, cancel and usage (0.1.0, used by the reference runner; the runner owns worktrees); workspaces, compile, suspend and resume, next work (M3)".
- AG §6 capabilities row: add `tool_isolation`.
- AG §6 status row: add "`status`: `known | estimated | unknown`".

**Alternatives.**
- A. Map MCP isolation onto `network_restriction`. They are different promises; a host can block network but still load local MCP servers.
- B. Keep "workspaces" in R-041 and add a `workspace()` function that just returns the runner's worktree. That is an empty interface written only to match wording.

**Recommendation.** The proposed rule.

## E6. Adapter selection and proving

**Question.** What qualifies an installed host? What about an untested version? Is there ever a fallback?

**Proposed rule.**
1. **Tested versions:** each named adapter keeps a list of host versions that passed its proving fixture (`runner/adapters/<name>/tested.json`, updated by the proving run). L-0030's versions are the first entries.
2. **Doctor:** `doctor` reads the installed version and reports `tested: true | false`.
3. **Untested version:** `start` refuses an untested version with `TN-ENV-ADAPTER-UNTESTED` (environment, exit 3) unless `--allow-untested` is passed. A run with the flag records `tested: false` on `run.started`.
4. **Selection:**
   - `--adapter` names one adapter, and there is **no fallback** when it is given.
   - With no `--adapter`, the runner uses `default_adapter` from `.tenet/runner.yaml` (E7).
   - Failing that, it uses the first adapter in the order `claude-code`, `copilot-cli`, `command` that is installed and tested.
   - The `adapter-fallback` fixture proves this order and that an explicit `--adapter` never falls back.
5. **Insufficient proving** (no named adapter tested): `command` still runs for development, and `doctor` says the release gate stays open for the Owner (AG §6, last paragraph).

**Exact text.** AG §6, after "Adapters in 0.1.0", add points 1–5 as one paragraph headed "**Selection and tested versions.**" C §13 (**PROTECTED – needs Owner approval**): register `TN-ENV-ADAPTER-UNTESTED` (environment, 3).

**Alternatives.**
- A. Accept any version and only warn. That is easier for users, but a changed flag or output format could make the runner misread a result.
- B. Fall back to `command` when the named adapter fails. That silently changes which agent ran, and with it the independence credited from trailers.

**Recommendation.** The proposed rule.

## E7. Configuration and budget

**Question.** Where is the `command` adapter's executable configured, and where does a USD budget come from?

**Proposed rule.** A local, uncommitted file, `.tenet/runner.yaml`:

```yaml
default_adapter: claude-code
adapters:
  command: {argv: [my-agent, --card, "{card}", --skill, "{skill}", --assignment, "{assignment}"]}
budget: {usd_per_step: 2.00}
```

It is validated by `runner/schema/runner.json`. `{card}`, `{skill}` and `{assignment}` are replaced literally, with no shell (AG §6). `usd_per_step` becomes `--max-budget-usd` for Claude Code. For hosts with no budget flag, the runner stops polling at the step timeout and records the cost it was told. Token budgets still come from the assignment's `budget_tokens`.

**Exact text.** AG §6, after the `command` adapter sentence, add: "Its `argv`, the default adapter and an optional `budget.usd_per_step` come from the local, uncommitted `.tenet/runner.yaml`."

**Alternatives.**
- A. Put it in `factory.yaml` (TS §6.4). That is the long-term home, but the file is protected and has no 0.1.0 schema, so every adopter would need a `change-policy` decision to run an agent locally.
- B. Command-line flags only. These are hard to repeat and easy to get wrong.

**Recommendation.** The proposed rule. Move it to `factory.yaml` in M3 with the engines.

## E8. Draft pull request and approval

**Question.** Who makes the "ahead commit", with which trailer, and who posts the approval request?

**Proposed rule.**
1. The runner runs `tenet new` (CP-0020 D5), then commits the new packet with the trailers `Tenet-Run: <run id>` and `Tenet-Task: <alias>`, pushes, and opens the draft (`gh pr create --draft`).
2. Shaper and other agent commits carry `Tenet-Agent: <card>` (AG §6 step 2). The packet's creation commit carries no `Tenet-Agent`, so it credits no independence.
3. The runner never posts the approval request or a reply. The recorder posts the request on the forge (R-080) after the push. The runner prints it and waits.

**Exact text.** AG §6 step 1: replace "If the forge needs an ahead commit, push the initial shaper work first." with "It commits `tenet new`'s packet with `Tenet-Run` and `Tenet-Task` trailers (no `Tenet-Agent`), pushes it, and then opens the draft; the recorder, not the runner, posts the approval request."

**Alternatives.**
- A. Wait for the shaper's first accepted output before the first commit, as AG §6 now allows. That delays the draft, and a failed shaper leaves no pull request to show the failure on.
- B. Let the runner post the approval request with `gh pr comment`. That duplicates the recorder's job and puts the request outside the evaluation binding.

**Recommendation.** The proposed rule.

## E9. Leases and takeover

**Question.** When may a second runner take an item, and what happens to the first attempt?

**Proposed rule.**
1. The runner takes a 30-minute lease and renews it on each poll (CP-0020 D10: new take, then release of the old one).
2. A second runner, or `start` after a crash, may take the item only when both hold:
   - the newest take has expired;
   - the recorded process is confirmed gone, using its identity (E10).

   Otherwise it refuses with `TN-WORK-LEASE`, shown as a refusal by the runner, and names the owner and expiry.
3. Takeover starts a new attempt. The old attempt's results are refused by `tenet result` (CP-0020 D6: its take is no longer current). Its worktree is kept as it was, and `status` shows "kept from attempt N".

**Exact text.** AG §6, Durable attempts, after "replaced attempts cannot submit": "Another runner takes over only after the lease expires and the recorded process is confirmed gone; the takeover is a new attempt and keeps the old worktree."

**Alternatives.**
- A. Take over as soon as the lease expires. If the old process is only slow, two agents could edit one worktree.
- B. Never take over automatically; always ask the person. That is safe, but a crash then always needs a person.

**Recommendation.** The proposed rule.

## E10. Process identity and stop

**Question.** How does the runner check that a PID is still the process it started, on three platforms, without native modules?

**Proposed rule.** `process_identity` is `{pid, started_at}`, read right after spawn:
- Linux: from `/proc/<pid>/stat`, field 22, with boot time.
- macOS: from `ps -o lstart= -p <pid>`.
- Windows: from `powershell -NoProfile -Command "(Get-Process -Id <pid>).StartTime.ToUniversalTime().ToString('o')"`, spawned with an argument array.

A PID whose start time differs is treated as gone. `stop` signals the process group on POSIX and runs `taskkill /T /PID` on Windows. It waits up to 10 seconds, then forces (`SIGKILL`, `taskkill /T /F`). It confirms exit by identity, and reports `confirmed: false` if it cannot.

**Exact text.** AG §6, after "`stop <work>` cancels the recorded process tree after validating PID": "(identity is `{pid, started_at}`, read through the platform's own tools; a different start time means the process is gone)".

**Alternatives.**
- A. PID only. It is simple, but after a reboot or PID reuse `stop` could kill an unrelated process.
- B. A lock file the host process holds. Hosts are third-party programs and won't hold it.

**Recommendation.** The proposed rule.

## E11. Local files and transcripts

**Question.** Where do host logs go, how long are they kept, and how does a user opt in to transcripts (R-107)?

**Proposed rule.**
- Host output goes to `.tenet/runs/<work>/logs/<step>-<attempt>.log`.
- `init` already treats `.tenet/` as local. The runner adds `.tenet/runs/` to `.git/info/exclude` if it is not ignored, and never edits `.gitignore`.
- Logs are deleted after 14 days on the next `start`.
- `--keep-transcripts` is the only opt-in. It is recorded on `run.started`, and then `record --run` accepts a `transcript` pointer (a local path and hash), never the text.
- Secrets are never written (R-107).

**Exact text.** AG §6, replace "Host logs stay local and never enter run records." with "Host logs stay in `.tenet/runs/<work>/logs/` for 14 days and never enter run records; `--keep-transcripts` lets a run record point to a local transcript by path and hash." R-107 is unchanged.

**Alternatives.**
- A. Keep logs forever. That is simpler, but they grow without limit and may hold sensitive content.
- B. Never keep logs. Then a failed step cannot be debugged.

**Recommendation.** The proposed rule.

## E12. Package and publication

**Question.** CP-0055 says "publish the runner at the matching core version", but CP-0024 owns publication. How is Tenet pinned?

**Proposed rule.**
- CP-0055 makes `runner/` a packable npm workspace:
  - `name: @vedprakash-m/tenet-runner`;
  - `version` equal to the root package's;
  - `dependencies: {"@vedprakash-m/tenet": "<same exact version>"}`;
  - no other runtime dependencies;
  - `bin: {"tenet-runner": "dist/cli.js"}`.
- A test asserts the two versions match and the packed file list.
- CP-0024 publishes both packages.

**Exact text.** Plan 0.1.0, CP-0055 *Behavior*: replace "and publish the runner at the matching core version" with "and make `runner/` packable at the core's exact version, depending only on that exact `@vedprakash-m/tenet` and Node built-ins; CP-0024 publishes it".

**Alternatives.**
- A. Use a peer dependency on Tenet. Users might then install a mismatched core, and the runner has to check it at start.
- B. Bundle the SDK into the runner. That creates two copies of the kernel that can disagree.

**Recommendation.** The proposed rule.

## E13. Real-sandbox proving

**Question.** Which sandbox, which identity, and who runs the paid hosts for the careful-lane proving?

**Proposed rule.**
- The proving runs in the second, public sandbox (L-0056 D4). That is where branch protection and CI §10 conclusions are observable.
- The runner pushes and opens pull requests as a `bots[]` identity signed in to `gh`, so the Owner can approve natively or by `/tenet approve` under CI §6 (**Proposed, needs Owner approval**).
- The Owner runs the paid hosts on their own machine, because builders do not hold the host sign-ins.
- Until then, the build is judged on the fake-host tests on three platforms, and the real-sandbox line is recorded as "pending real-sandbox observation" in the packet's evidence. This matches the standing acceptance of that wording.

**Exact text.** Plan 0.1.0, CP-0055 *Proving*: after "in a real sandbox" add "(the public sandbox of L-0056 D4, pull requests opened by a `bots[]` identity, hosts run by the Owner; until then recorded as pending real-sandbox observation)".

**Alternatives.**
- A. Use the private `tenet-sandbox`. It works for signing, but CI §10's `neutral` against `failure` under a required check is not observable there (L-0030 Owner's items).
- B. Open pull requests from the Owner's account. The Owner then cannot natively approve their own pull request, and only the comment form remains.

**Recommendation.** The proposed rule.

---

## Revision 2 (after GPT's cross-review)

GPT cross-reviewed b7956a7 on #152. This revision answers each item. Where a Revision 2 item and E1–E13 above differ, **Revision 2 wins**. The spec edits on this branch now carry its rules, or link here for the details. Protected changes are still marked **Proposed, needs Owner approval**, and PRD changes are L1 and **Proposed, needs Owner approval**.

The CP-0020 decisions it relies on are in the settled [Revision 2](../CP-0020-host-bindings/decisions-proposed.md#revision-2-after-gpts-cross-review): R2-D4 (SDK names), R2-D5 (creation intent), R2-D6 (receipt), R2-D10 (fence) and R2-D13 (`next` and `record --run`). I agree with GPT that the E2/E3 edits and CP-0020's R2-D13 should be approved as one decision.

| Item | GPT | Revision 2 |
|---|---|---|
| R2-E1 | blocked | Resolved: tool-neutral R-080 wording |
| R2-E2 | blocked | Resolved: `workNext` with a pinned records revision |
| R2-E3 | blocked | Resolved: typed request (CP-0020 R2-D13) |
| R2-E4 | blocked | Resolved: per-work states and an aggregate exit |
| R2-E5 | blocked | Resolved, still L1 |
| R2-E6 | blocked | Resolved: qualification records; fail closed |
| R2-E7 | blocked | Resolved: schema, location and precedence |
| R2-E8 | blocked | Resolved: existing work, or an explicit `--new` |
| R2-E9 | blocked | Resolved: local reservation and a stable fence |
| R2-E10 | blocked | Resolved: four identity states; uncertain stops block |
| R2-E11 | blocked | Resolved: no raw output by default |
| R2-E12 | buildable | Kept, with paired install proving |
| R2-E13 | buildable | Kept, with a list of what to record |

### R2-E1. Network use

**Resolved.** The R-080 addition is now tool-neutral (R-003):

> The optional reference runner (R-224) uses the network only through the user's own configured Git and forge command-line tools, for these operations: pushing the work's branch; creating, readying and reading its pull request; fetching the records ref; and reading the pull request's checks. The recorder alone writes decision requests and replies. The runner's fetches and pushes never widen what a host it launches may do (R-105). The agent host makes its own calls.

- `git` and `gh` are named only in AG §6, as the 0.1.0 binding, and are marked non-normative there.
- The runner never reads or stores a forge token. It calls the configured tools, which use the user's own sign-in.

### R2-E2. Reading state

**Resolved.**
1. The runner calls the SDK's `workNext` (CP-0020 R2-D4), not `run` and not MCP. The result is CP-0020 R2-D13's `{records_revision, work, next_actions: [{who, action, command, request?, card?}]}`. `card.locator` names the card record on the records ref (CI §4), so no forge display is parsed.
2. **Pinning.** Before each read, the runner fetches the work's branch and `refs/tenet/records` with the configured Git tool. It then calls `workNext`, and keeps the returned `records_revision` in its receipt for that step. Every decision the runner makes in that step uses that one revision.
3. **States.**
   - No card yet: `waiting-ci`, and poll again.
   - A card for another tested revision: superseded. The runner ignores it and waits (R2-D13 reports it as `ci/wait-for-evidence`).
   - A `records_revision` older than the one in the runner's receipt (for example after a forced fetch): stale. The runner fetches again and does not act.
   - Request present, `who` a person: `waiting-human`.
4. **Architecture.** `next` lives in `src/views/next.ts` (CP-0020 R2-D4). MCP and CLI share it, and the runner reaches it only through the published SDK (TS §1).

### R2-E3. Run records

**Resolved** with CP-0020 R2-D13's typed request: `{schema_version: 1, type: run.started | run.steered | run.ended, work, by, run_id, seq, data}`.
1. **Keys.**
   - `run.started`, `seq` 0. `data`: actor chain (runner → adapter → card), environment (adapter, host version, platform, `tested`, `allow_untested`, `usd_cap`).
   - `run.steered`, `seq` 1…n: used only when the runner restarts a step after a recovery. `data`: the recovery action.
   - `run.ended`, last `seq`. `data`: usage, cost with status, the adapter's terminal `state`, subrun summaries.
2. **Ordering.** The runner writes the request to `.tenet/runner/requests/<work>/<run_id>-<seq>.json` (temp file and rename), then calls `recordRun`, then writes `recorded: true` in that file. On resume, any request without `recorded` is sent again. A `TN-WORK-DUPLICATE` warning means it was already appended, and the runner marks it recorded.
3. **Quick changes.** Events go to `.tenet/runs/pr-<n>/events/` and stay local. Only local `status` and `inspect` read them. The recorder never replays them, because they are never committed.
4. **Transcripts.** `record --run` refuses `transcript`. Any opted-in transcript pointer stays in local runner metadata (R2-E11), never in an event, so a replay never meets a local path.

### R2-E4. Command shape

**Resolved.** AG §6 now carries this table, replacing the old one-work form.

| Form | Meaning |
|---|---|
| `tenet-runner start <work>… [--adapter <name>] [--until approval\|pull-request\|done] [--wait-minutes <n>] [--parallel <n>] [--allow-untested] [--keep-transcripts]` | Works each named, existing item: at most `--parallel` at once (default 1), one attempt per item |
| `tenet-runner start --new --title <t> --type <type> --work-type <wt> [--lane <l>] [--base <b>] [options]` | Creates one item (R2-E8), then works it |
| `--until approval` | That item's goal is reached when a person's decision is the next action |
| `--until pull-request` | Reached when the accepted candidate is pushed and its pull request is ready for review |
| `--until done` (default) | Reached when the work is closed |
| `--wait-minutes <n>` | How long to poll at a human gate, in minutes (default 0: return at once). CI waits use `limits.ci_wait_minutes` (R2-E7, default 60). Polls are every 30 s |
| `status <work>…` | `{works: [{work, phase, attempt, step, recovery_action, lease, stop_state}]}` |
| `stop <work> [--release-uncertain]` | `{stopped, confirmed, kept_files, stop_state}` (R2-E10) |
| `doctor [--qualify <adapter>]` | `{adapters: [{name, version, platform, tested, qualification, capabilities}], bots_hint}` (R2-E6) |

**Per-work result.** `start` returns `{works: [{work, state, attempt, code?}]}`. `state` is one of:

| State | Meaning | Exit |
|---|---|---|
| `reached` | Stopped where `--until` asked, or the work was already past that point (nothing done) | 0 |
| `waiting-human` | A person acts next, before the `--until` point, and the wait ran out | 1 |
| `waiting-ci` | No matching CI card within `ci_wait_minutes` | 1 |
| `escalated` | A stop threshold or `limits.steps` called `tenet escalate` | 1 |
| `stopped` | `stop` or an interrupt ended it; files kept | 1 |
| `failed` | The host ended `failed` and no retry remained | 1 |
| `refused` | A code refused it; `code` names it | the code's exit |

**Aggregate exit.** The highest-precedence exit among the works, using C §8's order: 2, 3, 4, 1, 0. A usage error in the command itself exits 2 before any work starts. Under `--json` the standard envelope wraps the result.

### R2-E5. Adapter contract

**Resolved.** The R-041 change stays an L1 change.
1. **Workspaces:** unchanged from E5. The runner owns worktrees; there is no adapter workspace function until M3.
2. **Usage:** R-041's "usage" is `status(run_id).usage`, present once `state` is terminal. There is no separate function.
3. **Cost encoding:** `cost: {amount: number | null, unit: string | null, status: known | estimated | unknown, basis?: string}`.
   - `known`: the host reported the amount in its own output (Claude Code `total_cost_usd`, Copilot CLI `premiumRequests`). It is the host's figure, not a bill.
   - `estimated`: the adapter computed it from usage with a rate table pinned in the adapter's source; `basis` names the table and its date. No 0.1.0 adapter estimates.
   - `unknown`: `amount` and `unit` are both `null`.
4. **`tool_isolation`:** `enforced` only when the adapter restricts **both** built-in tools and MCP servers to the card's grant, **and** the qualification record (R2-E6) shows that on the exact host version. `declared` when the flags are passed but not proven. Otherwise `none`. In 0.1.0 Claude Code and Copilot CLI are `declared`, and `command` is `none`. Tool, path and network isolation stay three separate keys.

### R2-E6. Adapter selection and proving

**Resolved.**
1. **Version.** Each named adapter reads `<host> --version` and extracts the first `MAJOR.MINOR.PATCH` with the adapter's fixed pattern. Output with no match is `unknown`, which counts as untested.
2. **Qualification record.** `doctor --qualify <adapter>` runs that adapter's qualification fixture (the `scripted-host` flow against the real host in a scratch repository) and writes a candidate record to `.tenet/runner/qualify/<adapter>-<version>-<platform>.json`: `{adapter, version, platform, ran_at, checks: [{name, ok}], capabilities, host_version_output_digest}`.
3. **Promotion.** A version becomes tested only when its candidate record is copied into `runner/adapters/<name>/tested.json` through a reviewed pull request. No run promotes itself. L-0030's versions are the first entries.
4. **Selection.**
   - An explicit `--adapter`, or a configured `default_adapter`, fails closed. If that adapter is missing, the code is `TN-ENV-ADAPTER-MISSING`. If its version is untested, the code is `TN-ENV-ADAPTER-UNTESTED`, unless `--allow-untested` is given. There is no fallback.
   - Discovery happens only when neither is set: the first installed and tested of `claude-code`, `copilot-cli`. `command` is never discovered.
   - `command` is used only when it is named or configured. It claims no qualification (`qualification: none` in `doctor` and on `run.started`), so it stays usable for development. AG §6's release-gate sentence is unchanged.
5. **Fixture.** `adapter-fallback/` keeps its plan name. It proves that an explicit or configured adapter never falls back, that discovery follows the order above, and that `command` is never discovered.
6. **Codes** (C §13 and messages §2, **PROTECTED – needs Owner approval**):

| Code | Class, exit | Message | Fix |
|---|---|---|---|
| `TN-ENV-ADAPTER-UNTESTED` | environment, 3 | {adapter} {version} on {platform} is not in the tested list. | Run `tenet-runner doctor --qualify {adapter}` and propose the record, or pass `--allow-untested`. |
| `TN-ENV-ADAPTER-MISSING` | environment, 3 | Adapter {adapter} is not installed or not configured. | Install the host, or set `adapters.command.argv` in `.tenet/runner.yaml`. |

### R2-E7. Configuration and budget

**Resolved.**
1. **Location.** `.tenet/runner.yaml` in the main checkout: the folder that holds the repository's common Git directory, never a worktree under `.tenet/runs/`. If `git ls-files` shows it tracked, the runner refuses with `TN-RUNNER-CONFIG`.
2. **Schema** (`runner/schema/runner.json`; unknown keys refused):

```yaml
schema_version: 1
default_adapter: claude-code         # optional; claude-code | copilot-cli | command
adapters:
  command: {argv: ["my-agent", "--card", "{card}", "--assignment", "{assignment}"]}
  claude-code: {executable: "claude"}     # optional path override
  copilot-cli: {executable: "copilot"}    # optional path override
limits:
  timeout_minutes: 30                # 1-240
  ci_wait_minutes: 60                # 1-1440
  usd_per_step: 2.00                 # optional, greater than 0
allow_unenforced_usd: false
transcripts: drop                    # drop | keep (R2-E11)
```

3. **Precedence:** command-line flag, then this file, then the defaults shown. If the file is missing, the defaults apply, and `command` is unavailable.
4. **Validation** happens before any Git change or launch. A failure refuses with `TN-RUNNER-CONFIG`.
5. **USD cap.** A cap is passed only to a host that accepts one (Claude Code `--max-budget-usd`, recorded as `usd_cap: declared`). For any other adapter, a set `usd_per_step` refuses with `TN-RUNNER-CONFIG` unless `allow_unenforced_usd: true`, and then `run.started` records `usd_cap: unenforced`. The E7 sentence that relied on the step timeout to limit cost is withdrawn: a time limit does not cap dollars.
6. Token budgets still come from the assignment's `budget_tokens`.

### R2-E8. Draft pull request and approval

**Resolved.**
1. **Existing work.** `start <work>…` takes existing items only: a work ID or alias, or `pr-<n>` for a quick change. An unknown selector refuses with `TN-USAGE-WORK` (CP-0020).
2. **Creation.** Only `start --new …` creates. It passes its inputs to `workNew` (CP-0020 R2-D5). The creation intent makes a rerun return the same ULID, and the runner's own receipt records `created: <ulid>`, so resume never calls `workNew` again.
3. **Bootstrap commit.** The runner stages only the paths in `workNew`'s `written`. It refuses (`TN-RUNNER-CONFIG`) if anything else is already staged. It commits with a `Tenet-Run` trailer and no `Tenet-Agent`.
4. **Receipts.** The commit receipt is `{commit, tree, paths}`, the push receipt `{remote, ref, sha}`, and the pull request receipt `{number, head, base}`. Each records the revision it acted on. AG §6's recovery table already says how each one is matched on resume.
5. **Approval.** The recorder posts the request on the pushed definition revision. The runner treats the definition as approved only when `workNext` shows a recorded decision whose definition digest equals the accepted, pushed definition. A draft or a push never implies approval.
6. **Quick lane.** `new --lane quick` writes nothing. The runner opens the draft from the first accepted commit.

### R2-E9. Leases and takeover

**Resolved.**
1. **Reservation.** Before any lease, the runner creates `.tenet/runner/works/<work>.json` exclusively, in the main checkout (R2-E7), outside every worktree. It holds `{host, boot_id, identity (R2-E10), attempt, fence, launched_at}`. The launch receipt goes in the same file before the host starts.
2. **Fence.** `fence` is CP-0020 R2-D10's fence. Renewals keep it, so a running attempt never goes stale by renewing. A takeover gets a new fence.
3. **Decision table.** When a runner finds an existing reservation:
   - same host, holder `live`: refuse `TN-RUNNER-BUSY`;
   - same host, holder `absent` or `reused`, and the lease expired: take over as a new attempt with a new fence; keep the old worktree and files;
   - same host, holder `absent` or `reused`, and the lease not yet expired: refuse `TN-RUNNER-BUSY`, naming the expiry;
   - holder `inaccessible` or `ambiguous`, a different host, or an `uncertain` stop: pending. Refuse `TN-RUNNER-BUSY` and say a person must confirm (R2-E10).
4. **Advisory leases stay advisory.** `tenet assign` and `move` still only warn (`TN-WORK-LEASE`, exit 0). Only the runner refuses. Cross-clone exclusivity stays out of scope (plan CP-0055 line 6).
5. **Code** (C §13 and messages §2, **PROTECTED – needs Owner approval**):

| Code | Class, exit | Message | Fix |
|---|---|---|---|
| `TN-RUNNER-BUSY` | policy refusal, 4 | {work} is held by attempt {attempt} on {host} ({holder_state}) until {expires}. | Wait, run `tenet-runner stop {work}`, or confirm the old process is gone with `stop {work} --release-uncertain`. |
| `TN-RUNNER-CONFIG` | usage, 2 | {file}: {problem}. | Fix {file} as its schema describes and retry. |

### R2-E10. Process identity and stop

**Resolved.** No native modules. Every probe runs through platform tools with argument arrays.
1. **Stored identity:** `{host, boot_id, pid, started_at, pgid?, command}`.
   - Linux: `boot_id` from `/proc/sys/kernel/random/boot_id`; `started_at` from `/proc/<pid>/stat` field 22 (clock ticks, exact).
   - macOS: `boot_id` from `sysctl -n kern.boottime`; `started_at` from `ps -o lstart=` (whole seconds); `command` from `ps -o comm=`.
   - Windows: `boot_id` from `Win32_OperatingSystem.LastBootUpTime`; `started_at` from the process's `StartTime` (100 ns).
   - POSIX hosts are spawned in their own process group (`pgid` = `pid`).
2. **States.**
   - `live`: same boot, and the start time matches. On macOS the command must also match.
   - `absent`: no such PID.
   - `reused`: the PID exists, but the boot or start time differs.
   - `inaccessible`: the probe was denied.
   - `ambiguous`: the probe ran but could not decide (for example, the boot ID could not be read).
3. **Stop.**
   - Identity is checked again immediately before each signal, and a non-`live` result stops the signalling.
   - POSIX signals the group, `TERM` then, after 10 s, `KILL`. "Gone" means `kill(-pgid, 0)` fails with no such process.
   - Windows uses `taskkill /T` then `/T /F`. "Gone" means no process remains in the descendant set captured at each poll.
   - A descendant that left the group or tree (for example by `setsid`) cannot be proven gone. Then `confirmed: false` and `stop_state: uncertain`.
4. **Uncertain blocks replacement.** The reservation stays, and `status` shows it. `stop <work> --release-uncertain` records a person's statement that it is gone (who, when) in the reservation, and only then may a new attempt start.
5. **Fixtures** in `stop-tree/`, on all three platforms: PID reuse (a recorded identity with a wrong start time), a surviving grandchild, and a probe that is denied.

### R2-E11. Local files and transcripts

**Resolved.** I agree that raw host output can hold secrets.
1. **Default.** No raw output is kept. The runner keeps only allowlisted structured diagnostics, in its step receipt: `{exit_code, state, duration_ms, usage, cost, error_class, files_changed}`. These are parsed from the host's JSON result, and no free text is copied.
2. **Opt-in.** `--keep-transcripts`, or `transcripts: keep` in `.tenet/runner.yaml`, writes raw output to `.tenet/runs/<work>/logs/<station>-<step>-<attempt>.log`. It is local only.
   - The pointer `{path, sha256}` stays in the step receipt, never in an event (R2-E3).
   - Before writing, the runner masks the values of any environment variable it passes whose name contains `TOKEN`, `KEY`, `SECRET` or `PASSWORD`.
   - `doctor` and the opt-in itself warn that transcripts may hold secrets the runner cannot recognise. R-107's "secrets are never written" continues to govern run records, which never hold transcripts.
3. **Retention.** On each `start`, the runner deletes `*.log` files older than 14 days, but only those whose resolved path is inside `.tenet/runs/*/logs/`, and never one belonging to an attempt whose reservation is `live` or `uncertain`.
4. **Ignore state.** `git check-ignore -q` is run on each log path. If a path is not ignored, the runner adds `.tenet/runs/` to `$(git rev-parse --git-common-dir)/info/exclude`. If a log path is tracked, it refuses with `TN-RUNNER-CONFIG`.

### R2-E12. Package and publication

**Kept.** Proving adds a paired install. Pack both tarballs. Install them together into an empty temporary project. Then check that:
- `tenet-runner --version` equals the core's version;
- the runner's `dependencies` lists exactly that core version and nothing else;
- the packed file list matches `files`.

The proving uses no peer dependency and no bundled core.

### R2-E13. Real-sandbox proving

**Kept.** The packet's evidence for the real-sandbox line records:
- the definition and candidate revisions accepted;
- the decision request ID;
- the evaluation ID and card locator;
- the adapter combination, with each host version, platform and qualification record.

The Owner provisions access and runs the hosts. Fake-host CI on three platforms supports the build. The line stays "pending real-sandbox observation" until the Owner runs it.

### Where the approved text goes

As for CP-0020: the Owner records a ledger entry approving this file by commit and item. AG §6, C §8 and C §13 then carry the rules or link to the item. The plan's Behavior line links here.

## Revision 3 (after the drafter's self-check)

The self-check on this pull request found four defects. These rules replace the parts they name. They are proposals like the rest. CP-0020's [Revision 3](../CP-0020-host-bindings/decisions-proposed.md#revision-3-after-the-drafters-self-check) holds the matching changes on its side.

### R3-E8. One checkout per branch

Git refuses to check out one branch twice, and R-224 requires the runner to work each item in its own worktree.

1. **New work.** `start --new` adds a worktree detached at the base commit and runs `workNew` inside it, so `new`'s `git switch -c` happens there. The person's checkout never holds the branch. The runner records the worktree's path in its receipt before calling `workNew`, so a retry finds the same creation intent (CP-0020 R2-D5). It may move the worktree under `.tenet/runs/<work>/` once the alias is known. The runner makes the first commit there (R2-E8 point 3).
2. **Existing work.** Before creating a worktree, the runner reads `git worktree list`. If a checkout other than its own holds the branch, or the branch's `HEAD` has no packet for the work (for example, after `tenet new` by hand with nothing committed), the work ends `waiting-human`. The message names the checkout and asks the person to commit and to switch it away. For a work made by hand, the person makes the first commit.
3. **No changes to a person's checkout.** The runner never switches, stashes, resets or commits in a checkout it did not create.
4. **Taking over by hand.** A person who wants the branch back stops the runner and removes its worktree with Git; `status` prints the path.

Alternative: let the runner work in whichever checkout already has the branch. It saves one manual step, but it edits the person's checkout and needs a change to R-224 (L1), so it is not recommended.

### R3-E9. Runner file and renewal

1. The runner's reservation is `.tenet/runner/works/<work>.json` (R2-E9). CP-0020's `resume` reads the same path (CP-0020 R3-D10).
2. The runner renews the lease when less than 10 minutes remain, not on every poll. Each renewal appends events to the work's packet, so renewing every 10 or 30 seconds would flood it.

### R3-E6. The tested list starts empty (replaces "L-0030's versions are the first entries")

L-0030 records which hosts the spike ran, not qualification records per version and platform. Each `tested.json` therefore starts empty. Every entry, the first included, comes from `doctor --qualify` run against the real host and copied in through a reviewed pull request. A record covers one version on one platform. Until one exists, discovery finds no adapter, and an explicit or configured adapter needs `--allow-untested`. CP-0055's build pull request carries the records for the platforms the Owner qualifies; E13's real-sandbox line stays "pending real-sandbox observation" until then.

### R3-Order. Build order and merge

E2 and E3 call `workNext` and `recordRun`, which CP-0020 owns (its [R2-D13](../CP-0020-host-bindings/decisions-proposed.md#r2-d13-next-and-record---run)). This pull request is rebased on that settled text. Approve E2, E3 and CP-0020 D13 as one decision.
