---
tenet: {spec: 1, doc: tech-spec, level: L2, version: "0.12", owner: ved}
sections:
  _preamble: {state: draft, digest: sha256:7d113e5be50da0b40316e223c71c43028b900679757986ea154af7af1e35241c, flags: []}
  1-the-agentsmd-block: {state: draft, digest: sha256:ddf223ae8f399877797fea51ab0dd55fa336ee16806f72e5e14295d38a04bdfc, flags: []}
  2-skills: {state: draft, digest: sha256:20287d61c9dbc4b4b96ba823ae54e498fa4c7377faf55b97b09cb143fbc2b9bf, flags: []}
  3-tagging-tests: {state: draft, digest: sha256:26cd385062914ff516f332c6758619e54cddbf01f33a3cf6f58a78d7c7c26c78, flags: []}
  4-skills-from-010: {state: draft, digest: sha256:64b3a968b15cc773e8a9988f4f3b698c8ec522cb95ac359531db5fdc0030da23, flags: []}
  5-loops: {state: draft, digest: sha256:7b513e1231a9f809cb50a093eca4525ecf1b52db64e2e73138a6cdeabeb5ed1e, flags: []}
  6-adapters-and-the-reference-runner-010: {state: draft, digest: sha256:30fa2dc1a36f383e6250128c882bdc5e57ff5ade77d5cf6d3747ba3ff2f99c90, flags: []}
---
# Tenet technical specification: what agents are given
> L2 · Version 0.12 · Draft · [Tech spec](../tech-spec.md) · Budget: 6,000 tokens · L-0024 · Previous: `archive/specs/tech-spec/agents.md@0.11.md`

**Context card.** This contract covers the `AGENTS.md` block, three alpha.0 skills, and runner test tags. CP-0012 ships them, CP-0010 installs them, and CP-0052 tests a fresh session. See Contracts §10 for hosts, ALG-10 for context, §5 for 0.1.0 loops, and §6 for adapters and the reference runner (R-224).
## 1. The `AGENTS.md` block
At most 1,500 tokens. `init` and `upgrade` fill the braces from policy and the detected runner.
```markdown
<!-- tenet:begin v{version} -->
## Working with Tenet

This repository's intent lives in specifications: {documents with their levels}.
Blessed text is the source of truth. Drafts are hints only.

Before you change code:
1. Get context for the paths you will touch: the MCP tool `tenet_context`, or
   `tenet context --paths <paths>`. Read every blessed requirement it returns,
   including the global rules. If it lists omitted IDs, ask for them by ID.
2. A requirement flagged `edited` or `sources-changed` still applies as blessed.
   Say so in your pull request if your change depends on it.

Every pull request:
- Has a `## Acceptance` section: an `Implements: {prefix}-12, {prefix}-14` line, then
  one line per item, `- [AB-1] what must hold`. Number items from 1 in each pull
  request. (A packet keeps this block in its `definition.md`.)
- Tags each test that shows an item: {tagging line for the detected runner}.
  A test that should keep proving a requirement also carries `[{prefix}-12]`.
- Never deletes, skips or weakens a test to make a check pass. If a test is wrong,
  explain why in the pull request.

Specifications:
- To change {L0–L2 documents}, edit the specification file in this pull request
  and say why. The edit is a proposal: the blessed text stays in force until its
  owner blesses the change. Never bless.
- A change to `tenet.yaml` (for example a new check) is also a proposal: make it
  in this pull request and say why; it counts once the Owner approves it.
- Never edit `{records}/blessed/`, blessing fields in front matter, `tenet.lock`
  or Tenet's workflows.

Working rules:
{working rules}

Stop and write your question in the pull request when a requirement conflicts
with the task, the same check fails three times, or passing would need a changed
test, acceptance item or specification.
<!-- tenet:end -->
```

**Working rules** (R-225). `{working rules}` is the text of `kit/practices/default.md`, unless `tenet.yaml` sets `agents.working_rules: off`, or a path to the project's own file (at most 400 tokens). The default:
```markdown
- State your assumptions. If the task can be read more than one way, say so and ask; don't choose silently.
- Make the smallest change that meets the acceptance items. No features, options or abstractions nobody asked for.
- Touch only what the task needs. Match the existing style. Don't tidy unrelated code; mention it instead.
- Remove only what your own change made unused.
- Before you start, say how each step will be checked; finish only when it is.
- Write plain words: say what you mean, without flourish.
```

These depend on the agent following them; the ones that can be checked are catalog ideas R-226 to R-230.

**Agent card shape** (tooling R-206), YAML front matter of `kit/agents/<name>.md`, with `kit/agents/drafter.md` as the reference:
**Required:** `name`, `version`, `role`, `kind` (`creator` or `critic`), `purpose`, `inputs` `{spec_levels, sections, artifacts}`, `outputs` `{result_schema, writes}` (`writes` for creators only; a critic returns findings and writes no files).
**Optional:** `tools[]`, `side_effects` `{filesystem, git, network}`, `paths` `{write, deny_read, deny_write}`, `acts_as`, `sponsor`, `stop_rules[]`, `eval_suite`.
- **Critics add:** `criteria`, `independence`, `finding_schema`, `abstain_when`.
## 2. Skills
Each skill is a `SKILL.md` in the open agent-skills format, under 2,000 tokens, with these steps.

**`tenet-draft-specs`** (onboarding):
1. Run `tenet onboard` and read `.tenet/onboard/assignment.json`.
2. Ask at most `assignment.question_limit` interview questions. Take them from `assignment.questions.project_kind` first, then fill from `assignment.questions.generic`, never repeating a question. Record the answers in `.tenet/onboard/interview.json`.
3. For each drafting unit in the assignment, in order:
   - read its slice of the inventory and its files
   - draft its sections into the output paths (onboarding §1); write nowhere else
   - cite every `observed` or `documented` statement (contracts §3)
   - mark never-dos `scope: global`
   - give prose sections `applies_to`
   - list disagreements as `CF-` items
   - write "undecided, needs the Owner" where nothing tells you
   - from existing instruction files (inventory kind `instructions`): turn project rules into requirements (`documented`, `scope: global`, citing the file) and working rules into a `Working rules` design section, without copying anything that is a secret or a personal detail
4. Run `tenet fix`, then `tenet check`, and fix every citation finding.
5. Self-check: list each statement its citation does not support, then correct it or mark it `inferred`. This is labelled a self-check; an independent review is a separate `spec-reviewer` assignment.
6. Commit the draft, run `tenet onboard --card` (which records `drafted_at_rev`), and open one pull request, "Set up Tenet", with the card as its description. Never bless and never resolve a conflict.

**`tenet-work-a-change`:**
1. Get context (step 1 of the block).
2. If the host can, open a draft pull request early; otherwise write the description at the end.
3. Write `## Acceptance`.
4. Write the code and the tagged tests.
5. Run the checks in `tenet.yaml` locally and `tenet check`.
6. Where the specification is wrong, edit it in the same pull request and say why (the block's "Specifications").
7. Follow the stop rules.

**`tenet-review-with-findings`:**
- Read the proof card first.
- Compare the touched requirements' blessed text with the change.
- Report each finding as `introduced`, `exposed`, `inherited` or `uncertain`, with a location or a reproduction (evidence.md §1, `review`).
- Never approve work you wrote.
## 3. Tagging tests
Tag the test name with the item or requirement ID in brackets. Where brackets are unavailable, use `tenet_AB_1` for `AB-1` or `tenet_R_12` for `R-12`. JUnit also accepts `tenet.case`.

| Runner | Example |
|---|---|
| vitest, jest, node:test, mocha | `it("[AB-1] retries once after a timeout", …)` |
| pytest | `def test_retries_once_tenet_AB_1():`, or `record_property("tenet.case", "AB-1")` in the test body |
| Go | `t.Run("[AB-1] retries once", …)` (reported as `TestRetry/[AB-1]_retries_once`) |
| JUnit 5 with Maven or Gradle | `@Test` then `void retriesOnce_tenet_AB_1()` |
| Rust | `#[test]` then `fn retries_once_tenet_AB_1()` |
| Anything else | `tenet_<ID with underscores>` in the name, or the `tenet.case` property |

An acceptance tag counts for a pull request only on lines that pull request adds (ALG-08). A requirement tag counts wherever it is.
## 4. Skills from 0.1.0
- **`write-a-definition`** (shaper):
  1. Get context for the paths the request names.
  2. Write `definition.md`: the intent in the requester's words; each acceptance item with its claim class, method, pass rule and test IDs.
  3. For each item, ask which blessed requirement it captures and what would make it true but wrong.
  4. Edit any specification the work changes, in the same branch, saying why.
  5. Run `tenet check`.
- **`write-independent-tests`** (test writer):
  1. Read only the approved definition and the public interfaces it names, never the builder's work.
  2. Write a failing test per item, tagged with its ID.
  3. Run them to confirm they fail on the current code, or fail because the tested symbol is missing.
  4. Hand them to `record --pin-tests`.

## 5. Loops

A loop is data in `kit/loops/<name>.yaml` (`kit/schemas/loop.json` validates structure and `route.on` keys; graph checks stay in `check --pack`, CP-0049). The pack names one **station loop** per station and lane (`define`, `build`, `verify`); they share the **fix loop**. Projects may only narrow a loop: fewer rounds, more checks, stricter cards.

| Field | Meaning |
|---|---|
| `loop`, `kind` | Name; `station` or `fix` |
| `applies` | `{station, lanes}` |
| `limits` | `{rounds}` (default 5; `tenet.yaml` may lower it) and `{steps}`, a total cap (default 20, [L-0043](../../ledger/L-0043-owner-decisions-0.2.0.md) OD-2; a pack may set a higher cap). If supplied, `steps` is a positive integer. The loop consumer uses the default without changing the source. A loop ends at agreement (no blocking critic finding) or `limits.rounds` |
| `steps[]` | In order; each has an `id` and a `kind` |

| Step kind | Fields | Does |
|---|---|---|
| `agent` | `card`, `inputs`, `outputs`, `tools?` (`read-only` for critics), `lanes?` | Writes an assignment (`tenet assign`), runs the card through the host or engine, accepts its result (`tenet result`) |
| `script` | `run`: a `tenet` command, never free shell | For example `verify --run-checks` or `record --pin-tests` |
| `human_gate` | `decision`, `options`: an ordered list of `{option, goto}`, with `stop` first | Posts a decision request; resolves through `tenet decide` or a forge reply |
| `set` | `set`: counters (`rounds: +1`); `then` | Counters only rise |
| `route` | `on`: a target for each of the three outcomes `advance`, `refuse`, `human-gate`, each a target or `{if, goto, else}` on counters | Evaluates the gate (ALG-07) and moves on its **disposition**: a refusal that only advises counts as `advance`, so observing never sends work back |

Routes map `records` and `advises` to `advance`. For `blocks`, take the first enforcing ALG-07 row, then claim ID order in row 8. ALG-07 still sets the overall verdict and display lead. Decisions map to `human-gate`; other refusals to `refuse`. Missing inputs or receipts wait without another attempt. Explicit human steps need their own decision. Repeating beyond the round or step cap escalates before host invocation.

**Inputs and outputs:**
- Inputs: `intake`, `context`, `definition`, `assignment`, `result`, `card`, `findings`, `tests`, `criteria` (`packets/<alias>-<slug>/criteria.json`, instantiated by the shaper; CP-0020 D12)
- Outputs: `definition`, `tests`, `result`, `findings`, `criteria`

**Targets:** a step `id`, `fix:<step id>`, `done` (the station's exit claims are evaluated and the work moves) or `stop` (`tenet escalate` writes the report). `fix:<id>` adds one to `rounds`, reruns that creating agent step with the findings (and, from a human gate, the person's comment), and continues from the step after it.

**Assignment:** `{work, station, step, attempt, card, inputs: [{name, source, trust, hash}], allowed_paths, budget_tokens, deadline}`. **Result:** `{work, step, attempt, assignment_digest, outputs, evidence?, proposed_events}`. Outputs and evidence references are lists of strings. A proposed event may be a full event record or a partial proposal containing only `type` and `data`. Every proposed event's type, whether full or partial, is limited to `claim.stated`, `work.changed` or `evidence.recorded`. Before gate acceptance or append, Tenet constructs and validates the canonical full event, including its `id`, `prev`, `work`, `time` and `by`. Tenet appends it only after the gate accepts it (R-018). An assignment is keyed by (work, station, step, attempt), stored at `.tenet/runs/<work>/assignments/<station>-<step>-<attempt>.json`, and its digest is SHA-256 over its RFC 8785 bytes; a separate receipt beside it records the lease fence, actor, card digest and input hashes checked before dispatch (R-105). Identical inputs reuse the assignment. Input `source` is a repository path or `event:`, `evidence:` or `pin:` with an ID. Only `context`, and `tests` outside careful and deep, may be omitted; any other missing input refuses dispatch. A result is accepted only for the newest attempt of its step, with a matching digest, a current lease take carrying its receipt's fence (renewals keep the fence; with a `null` fence, no other owner has taken a lease since) and outputs `<path>@sha256:<hex>` inside `allowed_paths`. Tenet writes the whole accepted set to an acceptance journal before appending, then appends in ID order; `resume` finishes an interrupted journal.

The assignment of each agent step lists the tracked, regular `AGENTS.md` files from the repository root down to its assigned paths, nearest last, as named inputs with path and digest, for the agent to read: at most 32 files, 16 KiB each, 64 KiB in total. They are read from the assignment's base commit when that commit is on the default branch, never from the change. If the base commit or one of these files cannot be read, all of them are left out; a file that is too large or not regular is left out alone. Either way there is a warning and the assignment goes ahead. The events `run.started`, `run.steered` and `run.ended` may carry `session_url` and `preview_url`: HTTPS, or HTTP only to `localhost` or a loopback address, at most 2,048 characters, without credentials, query, fragment or a recognized secret.

**Pinned tests.** `record --pin-tests` takes the accepted test-writer assignment and approved definition. It records work, assignment, attempt, writer actor and card digest, definition digest, baseline subject, mapped cases, baseline failure ID and sorted test paths with content digests. Harness failure is inconclusive. Changed approved definition or test content invalidates the pin. Refresh only via the independent writer before build. Pin provenance and CI evidence stay separate. A pin is `packets/<alias>-<slug>/pins/<id>.json`: `{id, work, assignment_digest, attempt, writer: {actor, card_digest}, definition_digest, baseline: {subject, result, failure_id?}, cases, tests: [{path, digest}], digest}`, cases and tests sorted, `digest` SHA-256 over the RFC 8785 bytes without `digest`. A pin also records `definition_approval`, the `decision.made` event that approved the definition, and its `definition_digest` equals the digest that approval bound. The baseline is the `git-tree` of the merge base of the work branch and its base when the pin is made (the code without the change). `record --pin-tests` runs the policy's checks that write a test report on a temporary clone of that commit with only the pinned test files added, and reads the reports by ALG-08. It runs no setup command and installs nothing. The clone uses the project's installed `node_modules` (the main checkout's when a linked worktree has none) through a link it removes first. Missing dependencies, manifests or lockfiles whose dependencies differ from that commit's, a package that resolves back into the checkout, or another ecosystem leave the pin inconclusive. It then removes the clone. Mapped cases are the definition's acceptance cases whose methods include `test`. Every mapped case must be reported failed there; a case that passed, errored, was skipped or is missing, a file that cannot load, a missing or unreadable report or a timeout leaves the pin inconclusive. The test writer's own evidence never sets the result. `failure_id` is the mapped case IDs, sorted and joined by commas. The pin ID is SHA-256 of (`assignment_digest`, `definition_digest`), so a rerun returns the same pin and appends nothing. The current pin is the newest pin from an accepted writer attempt whose approval is still the latest. `assign` checks the writer's agent definition differs from the actual builder's when it writes the build assignment. A careful or deep build assignment's `tests` input is `pin:<id>` with the pin digest and needs a current pin whose baseline is not inconclusive; after build has started an invalid pin refuses with `TN-WORK-PIN` and the loop stops.

**Static checks** (`tenet check --pack`): inspect after creation; counters only rise within limits. Routes cover all three outcomes and all targets exist. Each `fix:<id>` names an earlier creating step. Human gates list `stop` first; read-only cards have no write tools. Implementation or test critics run after the relevant scripts. Review definitions before creating tests.

**Worked loops** (the `minimal` pack, careful lane):

```yaml
loop: define                      # kit/loops/define.yaml
kind: station
applies: {station: define, lanes: [careful, deep]}
limits: {rounds: 5}
steps:
  - {id: shape, kind: agent, card: shaper, inputs: [intake, context], outputs: [definition, criteria]}
  - {id: review, kind: agent, card: spec-reviewer, inputs: [definition, context], outputs: [findings], tools: read-only}
  - {id: next, kind: route, on: {refuse: {if: "rounds < limits.rounds", goto: "fix:shape", else: approve}, advance: approve, human-gate: approve}}
  - {id: approve, kind: human_gate, decision: approve-definition, options: [{option: stop, goto: stop}, {option: revise, goto: "fix:shape"}, {option: approve, goto: tests}]}
  - {id: tests, kind: agent, card: test-writer, inputs: [definition], outputs: [tests]}
  - {id: pin, kind: script, run: record --pin-tests}
  - {id: exit, kind: route, on: {advance: done, refuse: stop, human-gate: approve}}
```

```yaml
loop: build                       # kit/loops/build.yaml
kind: station
applies: {station: build, lanes: [quick, careful, deep]}
limits: {rounds: 5}
steps:
  - {id: work, kind: agent, card: builder, inputs: [assignment, context, tests], outputs: [result]}
  - {id: checks, kind: script, run: "verify --run-checks --local --work {work}"}   # writes a local advisory card for the judge
  - {id: inspect, kind: agent, card: judge, inputs: [result, card, criteria], outputs: [findings], tools: read-only, lanes: [careful, deep]}
  - {id: next, kind: route, on: {advance: done, human-gate: decide, refuse: {if: "rounds < limits.rounds", goto: "fix:work", else: decide}}}
  - {id: decide, kind: human_gate, decision: accept-findings, options: [{option: stop, goto: stop}, {option: revise, goto: "fix:work"}, {option: accept-with-findings, goto: done}]}
```

```yaml
loop: verify                      # kit/loops/verify.yaml
kind: station
applies: {station: verify, lanes: [quick, careful, deep]}
limits: {rounds: 5}
steps:
  - {id: checks, kind: script, run: "verify --run-checks --local --work {work}"}
  - {id: inspect, kind: agent, card: judge, inputs: [result, card, definition, criteria], outputs: [findings], tools: read-only, lanes: [careful, deep]}
  - {id: next, kind: route, on: {advance: done, human-gate: decide, refuse: back}}
  - {id: decide, kind: human_gate, decision: accept-findings, options: [{option: stop, goto: stop}, {option: revise, goto: back}, {option: accept-with-findings, goto: done}]}
  - {id: back, kind: script, run: "move --to build --reason verify-refused"}   # last step: the loop ends and the build loop runs
```

```yaml
loop: fix                         # kit/loops/fix.yaml
kind: fix
applies: {station: build, lanes: [quick, careful, deep]}
limits: {rounds: 5}
steps:
  - {id: count, kind: set, set: {rounds: +1}, then: repair}
  - {id: repair, kind: agent, card: builder, inputs: [assignment, context, tests, findings], outputs: [result]}
  - {id: checks, kind: script, run: "verify --run-checks --local --work {work}"}
  - {id: next, kind: route, on: {advance: done, human-gate: stop, refuse: {if: "rounds < limits.rounds", goto: count, else: stop}}}
```

**Waiting, failures and late evidence.** With no CI card for the tested revision the route waits: no round, no failure, and `next` says to wait for the card. A forge retry is a new observation (kernel §2); each completed observation gets one evaluation. Evaluations are deduplicated by (work, station, tested subject, policy revision). One failure is a distinct evaluation whose disposition is `blocks`. Advisory refusals take the `advance` edge but neither count nor reset the count; only an `advance` verdict resets it. At `stop.failing_evaluations` the gate writes `stop` and the executor goes to `stop` whatever the route says. `escalate` is idempotent on (work, station, the gate event that met the threshold), so the third failure opens one escalation. Evidence for a revision the work has left is recorded; it supports a later evaluation only if its subject and evaluation basis match, and it never moves the work or closes an escalation by itself.

**Criteria.** `criteria.json` validates against its schema and its `implements` equals the definition's requirement IDs. The `approve-definition` request binds the definition and criteria digests, and a judge assignment's `criteria` hash must equal the approved one (CP-0020 D12).

A loop ends after its last step; the executor then runs the loop for the work's current station. `verify --run-checks --local --work <work>` refuses uncommitted tracked changes, runs the checks on `HEAD` and writes `.tenet/runs/<work>/card.json` (`{schema_version, work, result: {id, digest}, tested_revision, subject, card}`; provenance `local`, badge advisory; the accepted result is committed first) for the judge. `tenet assign` refuses a judge assignment whose card does not match the newest accepted result. The station's exit uses the CI card. The executor publishes the accepted candidate before waiting for that card. The Verify loop matches the work, tested revision and evaluation before requesting its exit. A missing result waits and a failed result follows its applicable blocking action. In host-driven mode the card's skill reads its step from the assignment, and the person or the engine starts the next agent from `tenet_next`. Engines compile the same file (M3).

## 6. Adapters and the reference runner (0.1.0)

**Adapter contract**: the 0.1.0 slice of R-041. An adapter is a module of the runner package exporting:

| Function | Returns |
|---|---|
| `capabilities()` | `{headless, structured_output, usage, cost, path_restriction, network_restriction, tool_isolation, cancel}`, each `enforced`, `declared` or `none`; `tool_isolation` means only the tools the card grants, built-in and MCP, are loaded, and is `enforced` only when the qualification record proves both on that exact host version ([R2-E5](../../packets/CP-0055-reference-runner/decisions-proposed.md#r2-e5-adapter-contract)) |
| `start({attempt, workdir, card, skill, assignment_path, budget_tokens, timeout_minutes})` | `{run_id, process_identity}`; launches the host non-interactively with the card's instructions and skill, pointed at the assignment |
| `status(run_id)` | `{state: running \| done \| failed \| cancelled, exit_code?, usage?: {input_tokens, output_tokens, cost: {amount, unit, status: known \| estimated \| unknown, basis?}}}`; `usage` (R-041) is present once `state` is terminal; `unknown` cost has `amount` and `unit` `null`; `estimated` needs a pinned rate table named in `basis` |
| `cancel(run_id)` | requests cancellation of the recorded process tree and returns whether termination was confirmed |
| `result(run_id)` | `{outputs, summary}`: summaries and hashes, never transcripts unless opted in (R-107) |

**Adapters in 0.1.0:**
The `command` adapter runs a configured executable and arguments, substituting `{card}`, `{skill}` and `{assignment}` literally without shell parsing. Its `argv`, the default adapter, limits and an optional `usd_per_step` come from `.tenet/runner.yaml` in the main checkout, outside every worktree; it is refused if tracked, validated before any Git change or launch, and command-line flags win over it. A USD cap is passed only to a host that accepts one; otherwise a set cap refuses unless `allow_unenforced_usd` is true. Schema, defaults and codes: [R2-E7](../../packets/CP-0055-reference-runner/decisions-proposed.md#r2-e7-configuration-and-budget).
- `claude-code` and `copilot-cli`, the two Spike D qualified (L-0030):
  - Claude Code runs `claude -p … --output-format json --permission-mode acceptEdits --allowedTools …` with `--max-budget-usd` when an explicit USD budget is available; its result reports `total_cost_usd` (cost `known`, unit USD).
  - Copilot CLI runs `copilot -p … --allow-tool … --output-format json -s`; its JSON lines end in a `result` event with `exitCode`, files changed and `premiumRequests` (cost `known`, unit `premium-request`). It loads the user's own MCP servers unless told not to, so the adapter turns them off; `tool_isolation` stays `declared` until proven.
  - Neither confines writes to `allowed_paths`, so `path_restriction` is `declared`.
  - Codex and Gemini command-line tools were not installed and remain untested.

**Selection and tested versions.** A version is tested on a platform only when its qualification record for that version and platform (from `doctor --qualify <adapter>`) is in `runner/adapters/<name>/tested.json` through a reviewed pull request. The lists start empty; every entry, the first included, is made this way. An explicit `--adapter` or a configured `default_adapter` fails closed: `TN-ENV-ADAPTER-MISSING` if absent, `TN-ENV-ADAPTER-UNTESTED` if untested unless `--allow-untested`, which `run.started` records. Only when neither is set does the runner pick the first installed and tested of `claude-code`, `copilot-cli`. `command` is used only when named or configured and claims no qualification. In 0.1.0 the runner owns worktrees; adapters have no workspace function. Details: [R2-E6](../../packets/CP-0055-reference-runner/decisions-proposed.md#r2-e6-adapter-selection-and-proving).

External engines implement the same contract.

**Runner.** The commands, per-work states and exits are in this table; the details are in [R2-E4](../../packets/CP-0055-reference-runner/decisions-proposed.md#r2-e4-command-shape). Git and the forge are reached only through the user's configured command-line tools; in 0.1.0 these are `git` and `gh` (non-normative).

| Form | Meaning |
|---|---|
| `tenet-runner start <work>… [--adapter <name>] [--until approval\|pull-request\|done] [--wait-minutes <n>] [--parallel <n>] [--allow-untested] [--keep-transcripts]` | Works each named existing item, at most `--parallel` at once (default 1) |
| `tenet-runner start --new --title <t> --type <type> --work-type <wt> [--lane <l>] [--base <b>] [options]` | Creates one item through `workNew`, once, then works it |
| `--until` | `approval`: a person's decision is next; `pull-request`: the accepted candidate is pushed and ready; `done` (default): the work is closed |
| `--wait-minutes <n>` | Minutes to poll at a human gate (default 0); CI waits use `limits.ci_wait_minutes` (default 60); polls every 30 s |
| `status <work>…`, `stop <work> [--release-uncertain]`, `doctor [--qualify <adapter>]` | As in Durable attempts below |

**Starting the verifier after a merge (CP-0028, CP-0043).** A project may copy the documented post-merge example; nothing is installed by `init` or `upgrade`. Its own workflow invokes `tenet-runner verify --merge <commit>` with the configured host adapter; the runner never calls a model itself, and the core CLI never calls a model or makes a new network request. The runner claims a durable dispatch key before launch and does not launch again when a prior launch is uncertain. The copied example uses one persistent runner and checkout; `verify --pending` revisits earlier unavailable recorder inputs and due windows, not only today's tip. The default writes an accepted report file and prints what to do next; `--propose` opens a packet report pull request with the user's configured Git and forge commands. Quick pull-request work is report-only. The verifier is read-only, abstains when the builder is the same or unknown, and never advances work.

Each work ends `reached` (exit 0), `waiting-human`, `waiting-ci`, `escalated`, `stopped` or `failed` (exit 1), or `refused` (its code's exit). The command exits with the highest-precedence exit among its works (C §8: 2, 3, 4, 1, 0).

1. On `start --new`, the runner adds its own worktree detached at the base commit, runs `workNew` inside it, so the work branch is checked out only there, and creates a **draft PR** before definition approval. It commits only the paths `workNew` wrote, with a `Tenet-Run` trailer (no `Tenet-Agent`), pushes, and opens the draft, keeping a receipt for each. The recorder, not the runner, posts the approval request; the definition counts as approved only when `next` shows a decision bound to the pushed definition's digest. Fetch the branch and records ref, then read the SDK's `workNext` and pin its `records_revision` for the step ([R2-E2](../../packets/CP-0055-reference-runner/decisions-proposed.md#r2-e2-reading-state), [R2-E8](../../packets/CP-0055-reference-runner/decisions-proposed.md#r2-e8-draft-pull-request-and-approval)). If a person acts next, print the request and wait up to `--wait-minutes`.
2. **Agent step:**
   - reserve the item in `.tenet/runner/works/<work>.json` and lease it (30 min, renewed under one fence when less than 10 minutes remain)
   - create or reuse the runner's own worktree under `.tenet/runs/` on the work's branch; a branch is never checked out twice, so when another checkout holds it, or its packet is not yet committed, the work ends `waiting-human` and the person is asked to commit and switch that checkout away. The runner never switches or edits a person's checkout ([R3-E8](../../packets/CP-0055-reference-runner/decisions-proposed.md#r3-e8-one-checkout-per-branch))
   - write assignment (`tenet assign`), start adapter, poll `status` every 250 ms until done, timeout, or budget limit
   - submit outputs via `tenet result`, publish accepted output only, commit with `Tenet-Agent: <card>`
3. **Script step:** run the named `tenet` command in the worktree.
4. **After an accepted candidate:** push before waiting for CI; mark the PR ready when requested. Never read or store credentials.
5. Wait for the card, then return to step 1.
6. Stop thresholds or `limits.steps` halt execution and call `tenet escalate`.

Each step records `run.started`/`run.ended` (typed requests through `recordRun`, retried by `(work, run_id, type, seq)`; a quick change keeps them local in `.tenet/runs/pr-<n>/events/`; [R2-E3](../../packets/CP-0055-reference-runner/decisions-proposed.md#r2-e3-run-records)) with actor chain (runner → adapter → card), usage, and cost status. Run records use these persisted formats:

| Value | Persisted format |
|---|---|
| `run_id` | A 1–256 character ASCII identifier matching `[A-Za-z0-9](?:[A-Za-z0-9_.:@/+-]{0,255})`; it is not restricted by guessed token lengths. |
| actor chain `card` (`actor_chain[2]`) | The same identifier format as `run_id`. |
| `recovery_action` | A 1–256 Unicode code point JSON string containing no control code from U+0000–U+001F or U+007F–U+009F. |
| `environment.host_version` | `unknown` when the adapter version is unavailable, for every adapter including `command`; otherwise `MAJOR.MINOR.PATCH`, each component one or more ASCII decimal digits. |
| `environment.usd_cap` | `declared` when a configured USD cap is enforceable, `unenforced` when the adapter cannot enforce a configured cap, and `null` when no cap is configured. |
| `cost.unit` | `null`, or 1–256 Unicode code points of bounded, control-free, non-secret text; an unknown cost has a `null` unit. |
| `cost.basis` and subrun `step` | The same identifier format as `run_id`. |
| `subrun_summaries` | At most 64 entries; each entry has a positive integer `attempt` and a `sha256:` assignment digest. |

Identifier and text values remain subject to R-107: secret markers and transcript content are refused, not normalized. **Limits:** single repo, no daemon, up to `--parallel` items (default 1) in isolated worktrees, one active attempt per item (cross-clone ownership advisory, R-037). **Trust:** runner executes, CI supplies evidence, cards treat runner as a host; `tenet-runner doctor` prints adapter capabilities and recommends `bots[]` (T4).

**Spawning.** Adapters use argument arrays without a shell (`MSYS_NO_PATHCONV=1` on Windows so Git Bash passes `/tenet approve` literally).

### Durable attempts and recovery

Persist work, station, step, attempt key, assignment digest, lease generation, process ID, expected revision, and receipts outside the worktree so they survive replacement. Reserve locally and renew leases; recheck authority and lease generation before accepting results, pushing, or updating a PR (replaced attempts cannot submit). The reservation file in `.tenet/runner/works/` holds the launch receipt and the fence, which renewals keep. Another runner takes over only after the lease expires and the recorded process is `absent` or `reused` on the same host; a live, uncertain, inaccessible, ambiguous or other-host holder refuses with `TN-RUNNER-BUSY`. The takeover is a new attempt with a new fence and keeps the old worktree ([R2-E9](../../packets/CP-0055-reference-runner/decisions-proposed.md#r2-e9-leases-and-takeover)).

| Point | Recovery |
|---|---|
| Assignment | Reuse the attempt's stored assignment; reassess when inputs change. |
| Process start | Persist launch intent first; resolve stored `run_id` via adapter after restart or reconcile via attempt key against durable process/result receipts. Ambiguous launch waits; never double-dispatch. |
| Result or commit | Verify output hashes and lease; reuse accepted receipt and commit. Keep dirty/ambiguous worktrees. |
| Push | Persist intended revision before push; read back remote state after interruption and reconcile before continuing. |
| Draft or ready PR | Match repo, head and target or recorded PR ID; reuse unique match; wait if ambiguous. |
| Human approval | Poll the exact request and persist its receipt; expired or changed requests remain pending. |

`status <work>` reports phase, attempt and recovery action. `stop <work>` cancels the recorded process tree after revalidating its identity `{host, boot_id, pid, started_at, pgid?, command}` before each signal (process group on POSIX, tree on Windows), confirms the owned group or tree is gone before replacement, and preserves uncommitted files. An unprovable stop is `uncertain`, blocks replacement and stays visible until `stop --release-uncertain` records a person's word ([R2-E10](../../packets/CP-0055-reference-runner/decisions-proposed.md#r2-e10-process-identity-and-stop)). By default no raw host output is kept, only allowlisted structured diagnostics; `--keep-transcripts` keeps local logs in `.tenet/runs/<work>/logs/` for 14 days, with the pointer in local runner metadata and never in run records ([R2-E11](../../packets/CP-0055-reference-runner/decisions-proposed.md#r2-e11-local-files-and-transcripts)). `doctor` prints adapter version and measured capabilities.

One named qualifying adapter plus `command` satisfies plan §1 (if none qualifies, `command` supports development while the release gate stays open for the Owner). Report unavailable cost or containment.

**Package.** Publish `runner/` as `@vedprakash-m/tenet-runner` at the Tenet version, with only Tenet and Node built-ins as dependencies.
