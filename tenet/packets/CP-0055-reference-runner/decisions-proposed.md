# CP-0055 proposed decisions

These answer the 13 rows in [preflight.md](preflight.md). Each item gives the rule I recommend, where its text goes, one or two alternatives, and the recommendation. The Owner approves or changes them item by item. Nothing here takes effect until the Owner approves it.

Drafted by the independent reviewer (Sonnet). The reviewer will later review CP-0055's build against the text the Owner approves, not against this draft.

Short names: AG is [agents](../../specs/tech-spec/agents.md), TS the [tech spec](../../specs/tech-spec.md), C [contracts](../../specs/tech-spec/contracts.md), PRD the [tooling requirements](../../specs/prd/tooling.md). Changes to C §8 are marked **PROTECTED – needs Owner approval**. Changes to PRD requirements are L1 changes and need the Owner as document owner (R-209).

Some items depend on CP-0020's proposals (branch `sonnet/cp-0020-contract`, D1–D11). Where they do, the item names the CP-0020 decision. If the Owner changes that decision, the item follows the approved text.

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
- The runner pushes and opens pull requests as a `bots[]` identity signed in to `gh`, so the Owner can approve natively or by `/tenet approve` (CI §6).
- The Owner runs the paid hosts on their own machine, because builders do not hold the host sign-ins.
- Until then, the build is judged on the fake-host tests on three platforms, and the real-sandbox line is recorded as "pending real-sandbox observation" in the packet's evidence. This matches the standing acceptance of that wording.

**Exact text.** Plan 0.1.0, CP-0055 *Proving*: after "in a real sandbox" add "(the public sandbox of L-0056 D4, pull requests opened by a `bots[]` identity, hosts run by the Owner; until then recorded as pending real-sandbox observation)".

**Alternatives.**
- A. Use the private `tenet-sandbox`. It works for signing, but CI §10's `neutral` against `failure` under a required check is not observable there (L-0030 Owner's items).
- B. Open pull requests from the Owner's account. The Owner then cannot natively approve their own pull request, and only the comment form remains.

**Recommendation.** The proposed rule.
