---
tenet: {spec: 1, doc: tech-spec, level: L2, version: "0.12", owner: ved}
sections:
  _preamble: {state: draft, digest: sha256:c75b8a27966fe6663b09cb22292c61effb0a82ab18c8debd0e29224f377f88e7, flags: []}
  1-files-and-identifiers: {state: draft, digest: sha256:1eb2103fcee7a4b90b333293e19395cfe80ef12e51c0de38d1f7c2d10ed96241, flags: []}
  2-pull-request-acceptance-block: {state: draft, digest: sha256:fca321e26a9226e1890aaca9b2b1463078b73d87f064b5a0a722507d44abc800, flags: []}
  3-specification-documents: {state: draft, digest: sha256:82d9839feb386783925c99a1dea0f49249268fc4eb79f98b81bc70f255d45976, flags: []}
  4-onboarding-files: {state: draft, digest: sha256:9dc9f5d6c7a2954a3dfd21e6b3543fad872ab72bbafef54c6888dfcf0169242b, flags: []}
  5-proof-card-and-board-models: {state: draft, digest: sha256:acc3c358c4f11aaa3a02f8317f5607d1becef30dc7bcccad597eb7933ad3592d, flags: []}
  6-test-reports: {state: draft, digest: sha256:a86cd163bf29b176796f05cf50127c81a46c6afdc971ca645d3f10cda7164ac2, flags: []}
  7-ci: {state: draft, digest: sha256:bcd17f1134981f757c8da69bd332e10511f9772aef49d8440aa02d4e49e29445, flags: []}
  8-commands: {state: draft, digest: sha256:31d62bc6e6f37249f333f6ad721b1c33a938b23214a66854072b14eb776971ff, flags: []}
  9-mcp: {state: draft, digest: sha256:c7779df21621b9008d0a31adada2895830d3392577fb9ab9f805816eeeab74b6, flags: []}
  10-install-manifest-and-hosts: {state: draft, digest: sha256:2872673d05e42172ebb73ebee1220ef6fa2754b032ed2fa843ae9b570f414f85, flags: []}
  11-determinism: {state: draft, digest: sha256:b86fa96c8e33512eb29329f45c30d9d22dbe7bbb158bb2fa5d5888a6b7401631, flags: []}
  12-evidence-payloads: {state: draft, digest: sha256:f85585320ac57d89a44c5c48490f09e432f242fc9e3d5875cec7445868f4d56a, flags: []}
  13-error-codes: {state: draft, digest: sha256:104d9d88cedfa45b7dc23265e79cd92443b01d18c699c79df171dd839622100d, flags: []}
  14-loops: {state: draft, digest: sha256:f544e221eb7b653f0f1be421becace4861a9bb8b8ac524fa1cd6d2f8668196a1, flags: []}
---
# Tenet technical specification: contracts

> Level L2 · Version 0.12 · Part of [tech-spec.md](../tech-spec.md) · Status: **draft, awaiting the Owner's approval** · Budget: 6,000 tokens · Added in L-0023 · Previous version: `archive/specs/tech-spec/contracts.md@0.11.md`

**Context card.** Formats, identifiers, grammars, and interfaces so two implementations emit identical files and outputs. Algorithms: [algorithms.md](algorithms.md); onboarding: [onboarding.md](onboarding.md); CI: [ci.md](ci.md); agent guidance: [agents.md](agents.md). Schemas in `kit/schemas/` (CP-0004) require ≥2 valid and ≥3 invalid fixtures; unknown keys fail except `x-`; files are UTF-8 LF.

## 1. Files and identifiers

| Item | Format |
|---|---|
| Requirement ID | `R-<n>` (prefix set by `specs.id_prefix`, default `R`); `n` is the next unused integer in the project; assigned by `tenet fix`; never reused |
| Acceptance item ID | `AB-<n>`, numbered from 1 within its pull request; stored as `pr-<number>/AB-<n>` |
| Work item | `pr-<number>` for a quick change; `CP-<6 Crockford Base32 chars>` alias for a packet, the first 6 characters of the base32 SHA-256 of its ULID, lengthened by one on collision; legacy `CP-NNNN` stays valid |
| Schema ID | `https://vedprakash-m.github.io/tenet/schemas/<minor>/<name>.json` (alpha.1 adds `subject`, `actor`, `claim`, `evidence`, `decision`, `event`, `work`, `criteria`, `step-assignment`, `step-result`, `loop`; 0.1.x adds `health-baseline`, `health-input`, see [health.md §1](health.md#1-health-schemas-and-inputs)), published with the release (L-0031) |
| ULID | 26 uppercase Crockford Base32 characters, monotonic within one millisecond |
| Test tag | `\[(AB-\d+|<prefix>-\d+)\]` in a test's full name, where `<prefix>` is `specs.id_prefix`; or `(?:^|[^A-Za-z0-9]|_)tenet_(AB|<prefix>)_(\d+)(?=$|[^A-Za-z0-9])` (`tenet_AB_1` means `AB-1`, and it also matches inside `test_retries_once_tenet_AB_1` or `suite > tenet_AB_1`); or a JUnit `<property name="tenet.case" value="…">`, or a CTRF `extra.tenet_cases` array. `AB`, `CF`, `Q` and `V` are reserved and can't be a requirement prefix; any other bracketed token (`[UTF-8]`) is ignored. ALG-08 says which tags count |
| Vision item ID | `V-(?:[A-Z]+)?\d+` (`V-2`, `V-P18`), numbered by `fix`; `serves:` takes a comma-separated list |
| Evaluation ID | First 16 hex characters of SHA-256 over RFC 8785 `{repository, work, tested_commit, base, acceptance_digest, implemented: [{id, blessed_digest}], policy_blob, tenet_version}` (`policy_blob` is the git blob ID of the target's `tenet.yaml`); a reply or approval binds it (ci.md §6). One evaluation can have several runs; each record is keyed by run and attempt (ci.md §4) |
| `tenet.lock` | `{schema_version: 1, package: "@vedprakash-m/tenet", version, integrity: "sha512-…", kit_sha256}`; `integrity` is registry `dist.integrity` when published (prereleases included), else local installed-file SHA-512 (`x-integrity-source: "local"`); CI verifies tarball `sha512` (registry) or installed-file `sha512` (local, degraded advisory); `kit_sha256` hashes sorted `<path>\0<sha256>` after CRLF/CR→LF normalization (`kit/` is UTF-8 text); `kit_path` sets vendoring |
| `.tenet/` | `manifest.json` (§10), `manifest.pending.json`, `onboard/` (§4), `reports/`, `cache/`, `runs/`; all git-ignored except `manifest.json` and a vendored `kit/` (`init` writes the `.gitignore` block) |
| `<records>/blessed/` | Copies of blessed section text and `log.jsonl` (one line per finished section action: `{doc, section, action: bless|confirm|reject|defer, by, at, minutes, statements: {drafted, kept, edited, adopted, added}, session_id?}`, where `statements` fields are `null` when unavailable), committed (ALG-03, ALG-13) |

## 2. Pull-request acceptance block

```text
## Acceptance
Implements: R-12, R-14
- [AB-1] one retry after a timeout
```

Parsing: exact `## Acceptance`/`### Acceptance`; optional `Implements:` (blessed IDs); one item per line (`- [ ] ` allowed). Missing heading returns `{implements: [], items: [], digest, problems: []}`. Ends at next heading or EOF; ignore code fences. `Implements:` matches `^Implements:\s*(.+)$` (comma-split across lines; deduped/sorted in digest). Items match `^\s*[-*]\s*(\[[ xX]\]\s*)?\[(AB-\d+)\]\s+(.+)$` (`item.text` trimmed; digest collapses internal whitespace). Missing `[AB-n]` emits `TN-ACC-MISSING-ID`; duplicate IDs emit `TN-ACC-DUP-ID` and skip repeats. `problems[]` sets `severity: "error", rule: null, file: null, line`. **Acceptance digest:** SHA-256 over RFC 8785 `{implements, items: [{id, text}]}` sorted by ASCII `id` (`a < b ? -1 : a > b ? 1 : 0`).

## 3. Specification documents

**Front matter** (YAML, first lines of the file):

```yaml
tenet: {spec: 1, doc: intent, level: L1, version: "0.1", owner: ved, drafted_from: 9f3c2e1, drafted_at_rev: 9f3c2e1}   # version uses /^\d+(?:\.\d+)*$/ (tenet fix defaults missing to "0.1")
# drafted_from: the inventory's revision (information only; onboarding drafts only); drafted_at_rev: the commit holding the agent's draft, set by `onboard --card` (ALG-13). Both optional before then
sections:
  requirements:                     # section slug (ALG-02)
    level: L1                       # optional; defaults to the document's level
    state: blessed                  # draft | blessed | rejected | deferred
    digest: sha256:0dbd08e5ad469fb93440fa5489aae662f07dd294fd2dc68cbf202b6df6527bae         # current text (ALG-02); null until `tenet fix` computes it
    blessed_digest: sha256:0dbd08e5ad469fb93440fa5489aae662f07dd294fd2dc68cbf202b6df6527bae # text last blessed; null until blessed
    blessed_at_rev: 9f3c2e1         # HEAD when blessed; null until blessed; information only, never required to exist
    anchors: {"src/retry.ts:40-48": "sha256:cb3a0834537f84c19727dce128035f7a9f16972c94a9253d457c0812e3e70328"}   # one per citation, set when blessed
    applies_to: ["src/checkout/**"] # optional; prose sections reach context through it (ALG-10)
    blessed_copy: tenet/blessed/<doc>/<slug>.md   # text in force (ALG-03)
    flags: []                       # edited | sources-changed
    recorded: self                  # self | forge | signed
    owner: payments                 # optional; else ALG-03 owner rule
    blessed_by: ved
    blessed_at: 2026-11-23T10:00:00Z
```

**CP-0068 AC-A1–A5 (L-0045).** `check`, `fix`, `onboard --card`, `bless` and `board` use `spec-front-matter.json` for the same validation. An existing assignment output with no front matter gives `TN-SPEC-NO-FRONT`. Malformed YAML or invalid fields give `TN-SCHEMA` and identify the JSON Pointers. Markdown outside the assignment is discovered as a specification only through its supported specification marker or explicit policy configuration. **CP-0071 (Owner decision, 2026-11-28).** A document whose marker has `doc: escalation` is validated as an escalation report but is not part of the specification set; board, card, check counts and the assignment leave it out. The document ID is lowercase kebab case, including IDs of specification parts. An empty `sections` map is valid for a draft. Older blessed entries that omit `recorded` are read as `self`.

`tenet fix` can create the missing header or fill missing structural fields. It preserves supplied valid fields and adds per-section draft state and digests. It reports invalid values it cannot repair and leaves the file intact. For existing records outside onboarding, mechanical edits can preserve incomplete legacy blessing metadata while `check` identifies the missing fields. `onboard --card` also tells the user to commit the repaired draft before retrying.

**Proposal (CP-0066 AB-E2):** `<blessed copy>.anchors.json` contains one record per citation: `{hash, start, end, blessed_at_rev}`. `hash` is the existing `sha256:…` value, `start` and `end` are nullable 1-based inclusive line numbers when a historical range cannot be recovered, and `blessed_at_rev` is the blessing commit. The sidecar never contains cited source text.

**Requirement line** (in a list item or a table's Requirement cell):

```text
- R-12 A payment that times out is retried once, never twice. {origin: observed; cites: src/retry.ts:40-48, test: checkout.retry.test.ts > retries once; serves: V-2}
```

A requirement's metadata block is a trailing `{…}` outside inline code at the end of a requirement line (`- <ID> <text> {…}`; table rows in onboarding §1); braces inside backticks, or anywhere else in a bullet, are prose. `{…}` fields split on `;` (`origin:`, `cites:`, `serves:`, `scope:`, `adopted_by:`; repeated keys overwrite); `cites:`/`serves:` split on `,`. Parsed item: `{id, text, origin, cites, serves, scope, adopted_by}` (`scope` is `"global"` or non-empty string, else `null`; other scalars nullable). `origin` is `observed|documented|asked|inferred`. `_preamble` has `heading: ""`; `section.level` defaults to `sections[slug].level ?? tenet.level ?? null`; omitted `applies_to` defaults to `[]`. Citations: `path:start-end`, `path:line`, `test: <file> > <name>`, `doc: path#slug` (forward slashes). Unclosed braces, metadata outside braces, unknown keys, or empty/invalid `origin` emit `TN-SPEC-REQ-META`. Bullets lacking an ID inside `Requirements`/`Vision`/`L0` sections, bullets ending with a trailing non-code `{…}` metadata block without an ID, or empty Requirement/Vision table ID cells emit `TN-SPEC-MISSING-ID` (prose bullets elsewhere, including braces inside backticks or mid-line, never emit it). Duplicate IDs emit `TN-SPEC-DUP-ID`.

**Conflicts and open questions** (sections named exactly `Conflicts` and `Open questions`):

```text
- [ ] CF-1 (section: requirements) README says two retries; src/retry.ts:42 retries once. | 1: retry once | 2: retry twice
- [x] Q-2 (section: vision) Who are the primary users? answer: returning shoppers
```

Parsed entries: `{id, checked: bool, section: string|null, text, resolution?: string, answer?: string}` (stripping trailing `| 1: …`, and `resolution:`/`answer:` when preceded by start, whitespace, `;` or `|`). An open item (`[ ]`) blocks blessing its named section until checked with `resolution:`/`answer:`, or deferred.

## 4. Onboarding files

`.tenet/onboard/inventory.json`: `{schema_version, revision, sources: {files: [{path, kind: source|config|test|doc|ci|adr|manifest|instructions, sha256, lines}], skipped: [{path, reason: env|credentials|archive|vendored|generated|excluded|binary|oversize}]}, modules: [{id, roots, languages}], tests: [{path, runner, cases}], docs: [{path, title, sections, last_changed}], owners: [{pattern, owners}], ci: [{path, commands}], size: {source_lines, areas, documentation_tokens}, layout: one-file | separate, units: [{id, paths, views}], findings: [{kind: dead-path | skipped-tests | owners-unmatched | no-test-report, path, message}], observations: {reports: [{path, sha256, runner, cases}]}}`. **CP-0068 AC-E4 (L-0044).** `documentation_tokens` is `ceil(total doc and adr characters / 4)`. Everything except `observations` is deterministic over `(HEAD, working tenet.yaml)`; `observations.reports` reads working-tree `.tenet/reports/*` and `checks[].report_path` (named by `sha256`, suppressing `no-test-report` when non-empty; tracked `.tenet/reports/*` stay in `sources.files`).

`.tenet/onboard/interview.json` (written by the agent): `{questions: [{id, text, answer, answered_at}]}`.

**CP-0068 AC-D2 (L-0045).** `.tenet/onboard/assignment.json`: `{schema_version, inventory, skill: "draft-specs", project_kind, views: [vision, requirements, design, experience, plan], layout, units, question_limit: 10, questions: {project_kind: [question], generic: [question]}, output: {paths}, rules: [no intent from code alone, every observed or documented statement cites, never resolve a conflict, never bless]}`. `questions.project_kind` is the set for the detected kind; `questions.generic` is always present. Each set has at most 10 questions. Ask at most `question_limit` questions in total, taking project-kind questions first and then non-repeating generic questions.

## 5. Proof card and board models

**Proof card** (`kit/schemas/proof-card.json`): `{schema_version, evaluation_id, tested: {commit, kind: merge-candidate|head, head, base}, acceptance_digest, requirements: [{id, excerpt, state, recorded, flags, why: implements|cited-code-changed|text-changed|same-area, tests: {expected, passed, failed, skipped, not_run}}], items: [{id, text, result: passed|failed|not-run|no-test|skipped, coverage: confirmed|not-confirmed, tests: {expected, passed, failed, skipped, not_run}, names: [full_name], authorship: written-here|tag-added-here|unknown, first_failure?}], tests: {report: ok|missing|malformed, total, passed, failed, skipped, failing: [full_name]}, weakening: {found, by: [{finding, file, names}], not_checked: [language]}, workflow_changed, protected: [path], blessings_changed: [{doc, section, blessed_by, commit_author}], deltas: [{doc, added, modified, removed}], health?: {totals: {holding, improved, regressed, waived, unknown, n_a}, sections: {blocking_regressed, tamper_watch, stale, config_changed, unknown, waived, advisory_regressed, improved, holding}}, tamper?: [path], overflow_ref?: string, rules: [{rule, mode, would_block, reason}], badge: advisory|verified-on-ci|intent-not-yet-blessed, why: [{text, class: checked|judge|host|not-tenet}], degraded: [reason]}`. `rules` keeps only `would_block === true` (pack order). `renderCard(model)` emits LF lines in order (UX Part 1A; templates in `plan/alpha.0b.md` CP-0051): (1) `### Tenet proof · <tested.commit.slice(0, 6)> (<merge candidate|head>) · <advisory|verified on CI|advisory · intent not yet blessed>`; (2) `Your intent this change touches` (non-`same-area`, then collapsed `same-area`); (3) `Acceptance` (or `! no acceptance items`); (4–6) `Tests … · … · …`, optional `Health:` / `! Tamper watch:` / sections (`overflow_ref` `proof/<work>/<evaluation_id>/<run_id>-<attempt>-card.md` on `refs/tenet/records` over `60,000` chars, [health.md](health.md)), optional `Blessings changed:`; (7) `Spec deltas:`; (8) `Would have blocked:`; (9) `Degraded:` and `Why:`. Goldens: `pkg/conformance/card{,s}/`.

**`board.json`** (`schema_version` 1; `--since <rev>` returns changes only; `specs` uses the §3 specification set): `{schema_version, as_of, read: {main, branches, records}, pack: {phases}, specs: [{path, section, level, state, flags, recorded?}], pending_blessings: [{path, section, conflicts, open_questions}], spec_debt?: [{kind: broken-citation|untested-requirement|over-budget, path, id: string|null, message}], items: [{id, title, lane, station, status, branch, age, depends_on, replay, lease, next_actions: [{who, action, reason, command, dispatch?}], claims: {applicable, satisfied, waived, unsatisfied}, guarantee, cost: {amount, unit, status: known|estimated|unavailable, source}}], decision_queue, review_queue, campaigns, active_runs?, areas: [{name, owner, promises, health, readiness, quarantined, waivers}], conflicts, flow, escalations}`. Alpha.0 fills `as_of`, `read` (`{main: <default branch commit|null>, branches: [], records: null}`), `specs` (`recorded` when `blessed`), `pending_blessings`, and `spec_debt`. **Proposal · CP-0066 AB-A11.** Resolve `read.main` from the local `origin/HEAD` ref when available, then known local or remote-tracking default-branch candidates. Use `null` if none resolve. The working-tree view's header separately names the checked-out branch and its commit.

**Alpha.1 full board (CP-0008, OD-10–OD-12).** Extend the version 1 model. Alpha.0 output stays valid. Item additions are `justified_station: string|null` (kernel §1), `tentative: boolean`, and `self_accepted: boolean` for below-verify owner self-acceptance. Keep claim ID arrays. Top-level additions are `modes: Record<rule, RuleMode>`, `findings: Finding[]`, `since` (the requested reachable ref), and `friction`. The full board emits `conflicts: [{work, heads}]` with event head IDs.

Version 1 readers accept legacy strings in `conflicts`, `decision_queue`, `review_queue`, and `active_runs`. Alpha.0 emits none of these top-level fields, so legacy strings come from hand-written or third-party version 1 files. For each legacy string `s`, normalize to the object below on load. Omit all fields not shown. Projections use objects only, and alpha.1 emits objects for all four fields. Removal of the string form is reserved for schema version 2.

| Field | Normalized legacy row |
|---|---|
| `conflicts` | `{work: s, heads: null}` |
| `decision_queue` | `{request_id: s}` |
| `review_queue` | `{work: s}` |
| `active_runs` | `{work: s}` |

- `decision_queue[]: {request_id, work, target, decision_kind, actor_eligible, expires_at}`, `review_queue[]: {work, judge, round, status, requires_human}`, and optional `active_runs[]: {work, station, step, attempt, adapter, started_at}`.
- `friction[]: {rule, refusals, overrides, waivers, not_useful, total_checks, not_useful_pct, false_blocks, false_blocks_per_100, flagged_for_demotion}`. Keep the minimum sample of 20 changes or 10 findings and the strict demotion thresholds in [CP-0008](../plan/alpha.1.md#cp-0008) (L-0048).
- `flow` uses the UTC rolling window `asOf − 30 days <= at < asOf`. Fields are `verified_per_week_by_lane: {quick, careful, deep, express}`, `lead_time_hours: {median, p85}`, `lane_mix_quick_express_pct`, `decision_wait_hours: {median, p85}`, `cost`, `escapes`, and `autonomy_share`. Each reported metric is `{value, unit, sample_size}` with null value when the sample is empty. Cost is `{value, unit, status, source, sample_size}`. Apply CP-0008’s formulas and the L-0048 sample, availability, and rounding rules.
- `campaigns` shows recorded campaigns read-only and is empty when none exist.

**CP-0068 AC-B1 (L-0045).** The proof card’s `protected` paths omit the first-setup exemptions from CI §10. If any are omitted, `why` contains one `class: host` entry with `text: "First-time setup: protected Tenet files are expected in this pull request."`

## 6. Test reports

Moved to [evidence.md §2](evidence.md#2-real-test-reports) (`TestReport`: `{runner, cases: [{full_name, file?, status: pass|fail|skip|error, attempts: [status], tags: [id], duration_ms?}], teardown_failed, inconclusive}`; `TN-REPORT-MISSING`/`TN-REPORT-MALFORMED`).

## 7. CI

Moved to [ci.md](ci.md) under the rollover rule: the test job and recorder, running checks, workflows, the records ref, verification, decisions, trust and the release procedure.

## 8. Commands

| Command | First | Writes | Notes |
|---|---|---|---|
| `init` | alpha.0 | files in the preflight, `.tenet/manifest.json` | `--yes`, `--local-hosts`, `--vendor`, `--force`; idempotent |
| `onboard` | alpha.0 | `.tenet/onboard/*`, drafted documents via the agent | `--inventory-only`, `--refresh` |
| `bless` | alpha.0 | front matter, `<records>/blessed/*` and its `log.jsonl` | refuses without a terminal (exit 2); per section: bless, confirm (`sources-changed`), edit, reject, defer |
| `context` | alpha.0 | — | `--paths`, `--ids`, `--query`, `--include-drafts` |
| `check`, `fix`, `split` | alpha.0 | `fix` and `split`: local files | `check --pack` |
| `board` | alpha.0 | — | `--all`; `--open`, `--since`, `--fetch` from alpha.1 |
| `upgrade`, `remove`, `doctor`, `mcp` | alpha.0 | lock, block, keys; nothing for `doctor`, `mcp` | |
| `level`, `rules` | alpha.1 | `tenet.yaml` | |
| `verify --local`, `verify --run-checks`, `verify --bundle`, `verify --record` | alpha.0 (`--local` in 0.1.1) | `tenet-bundle/` (except `--local`, which cleans up its temporary bundle); the check run; the records ref | `--local` runs configured checks on the working tree against the default branch's merge base with no CI event file and no network, printing a local preview proof card (`{card, markdown, conclusion, bundle}` under `--json`); the other modes are CI only (ci.md); `--record` signs from `verify` |
| `new`, `move`, `status`, `task done`, `close`, `resume`, `decide`, `resolve`, `escalate`, `lease`, `release`, `assign`, `result`, `inspect`, `record`, `agent check`, `skill list`, `build --target agents-md` | 0.1.0 | packets and events | |
| `tenet-runner start`, `status`, `stop`, `doctor` | 0.1.0 | worktrees under `.tenet/runs/`; run events | separate package (agents.md §6) |
| `import` | 0.1.x | packets | |
| `conform` | M4 | — | |

Global flags: `--json`, `--cwd`, `--quiet`, `--verbose`, `--offline`. Under `--json` stdout emits `{ok, command, version, result, errors: [finding]}`; human text goes to stderr. **Finding:** `{code, severity: error|warning|advise, rule, file, line, message, fix}` (`rule`/`file`/`line` nullable); `check` / `tenet_check` return `{findings, summary: {errors, warnings, advises}}` sorted by `file ?? ""`, numeric `line ?? 0`, `code`, `message`. **Command results** (`kit/schemas/results/<command>.json`, CP-0004): `init` `{plan, wrote, findings}`; `onboard` `{preflight, inventory, findings, assignment}` (`--card`: `{card, drafted_at_rev}`); `bless` `{blessed, confirmed, rejected, deferred, minutes}`; `context` `tenet_context`; `fix` `{changes}`; `split` `{moved, pointer}`; `board` `board.json`; `upgrade` `{from, to, changed}`; `remove` `{removed, kept}`; `doctor` `{checks: [{name, ok, detail}]}`; `verify --record` `{evaluation_id, conclusion, wrote}`. Exit precedence: 2 usage, 3 environment, 4 policy refusal, 1 check/gate failed, 0 ok (§13). PR replies (`/tenet approve|pick|bless|not-useful`) arrive in alpha.1 (`ci.md §6`).

## 9. MCP

In [mcp.md §1](mcp.md#1-mcp), moved under the rollover rule.

## 10. Install manifest and hosts

In [onboarding.md §2](onboarding.md#2-install-and-upgrade), moved under the rollover rule.

**Proposal (CP-0066 AB-B4):** `tenet init` accepts repeatable `--host <name>` values from `claude`, `cursor`, `copilot`, and `vscode`. Each selection plans that host's repository writes exactly as if its marker existed; an omitted, undetected host contributes no writes. Unknown names are `TN-USAGE-INIT` (exit 2).

## 11. Determinism

Normalize CRLF to LF before hashing text; store paths with forward slashes; call git with `-c core.quotepath=false`; serialize JSON for hashing with RFC 8785 (keys in UTF-16 code-unit order; `NaN`, `Infinity` and `undefined` refused); timestamps UTC RFC 3339 with seconds; the clock is injected, never read inside algorithms.

## 12. Evidence payloads

In [evidence.md §1](evidence.md#1-evidence-payloads).

## 13. Error codes

Every error carries its code, plain words and a fix (R-083). What each situation concludes on the forge, at each level, is [ci.md §10](ci.md#10-outcomes). **Structural** codes always fail `check` (exit 1); **rule** codes fail only when `enforce` under `--ci --base`/gates (`observe`/`advise` advise exit 0); direct local `check` keeps `TN-CITE-*` as `error` (exit 1).

Use [messages §2](messages.md#2-message-and-fix-table) for the registered message and fix and [messages §3](messages.md#3-alpha1-message-templates) for the alpha.1 templates. CP-0007, CP-0050, CP-0019 and CP-0008 use those templates with the exits below.

| Codes | Kind | Exit |
|---|---|---|
| `TN-USAGE-*`, `TN-USAGE-REF`, `TN-USAGE-BUDGET`, `TN-BLESS-NO-TTY`, `TN-INIT-NO-TTY`, `TN-REMOVE-NO-TTY` | usage | 2 |
| `TN-ENV-NODE`, `TN-ENV-GIT`, `TN-ENV-NO-COMMIT`, `TN-ENV-NOT-GIT`, `TN-ENV-OFFLINE`, `TN-ENV-REGISTRY`, `TN-POLICY-MISSING` | environment | 3 |
| `TN-POLICY-LOOSEN`, `TN-POLICY-RULE`, `TN-POLICY-RULE-DECISION`, `TN-INIT-EXISTS`, `TN-BLESS-OPEN-CONFLICT`, `TN-BLESS-INFERRED` | policy refusal | 4 |
| `TN-SCHEMA`, `TN-POLICY-SCHEMA`, `TN-BACKTEST-INCOMPLETE`, `TN-SEALED-DIRTY`, `TN-PATH-ESCAPE`, `TN-SPEC-NO-FRONT`, `TN-SPEC-DUP-SECTION`, `TN-SPEC-DUP-ID`, `TN-SPEC-MISSING-ID`, `TN-SPEC-REQ-META`, `TN-SPEC-BLESSED-COPY`, `TN-SPEC-UNCOVERED-VISION`, `TN-KIT-EDITED`, `TN-KIT-INVALID`, `TN-KIT-MISSING`, `TN-LOCK-INVALID`, `TN-LOCK-MISSING`, `TN-EV-DUP`, `TN-EV-CYCLE`, `TN-EV-CROSS-WORK`, `TN-EV-NO-CREATE`, `TN-EV-RESOLVE`, `TN-DEC-ACTOR`, `TN-DEC-CONFLICT`, `TN-DEC-KEY-REVOKED`, `TN-DEC-SELF-VERIFY`, `TN-ACC-MISSING-ID`, `TN-ACC-DUP-ID`, `TN-INTERNAL` | structural | 1 |
| `TN-GATE-FROZEN`, `TN-GATE-CONFLICT`, `TN-GATE-UNKNOWN`, `TN-POLICY-INCOMPATIBLE` | ALG-07 rows 1–4, `always-enforce` ([L-0043](../../ledger/L-0043-owner-decisions-0.2.0.md) OD-9) | 1 in every mode |
| `TN-CITE-FILE`, `TN-CITE-RANGE`, `TN-CITE-HEADING`, `TN-CITE-TEST` (rule `citations-valid`); `TN-BUDGET` (`budget`); `TN-WEAK-*` (`tests-not-weakened`); `TN-PROTECTED` (`protected-surfaces`); `TN-ACC-UNPASSED` (`acceptance-passed`); `TN-HEALTH-*` (`TN-HEALTH-BASELINE`, `TN-HEALTH-CONFIG-CHANGED`, `TN-HEALTH-INCOMPATIBLE`, `TN-HEALTH-PROVENANCE`, `TN-HEALTH-REGRESSED`) and `TN-WAIVER-EXPIRED` (`health-ratchet`); `TN-GATE-STOP` (`stop-threshold`); `TN-GATE-TRUST` (`protected-surfaces`); `TN-GATE-REVIEW` (`review-converged`); `TN-GATE-CLAIM`, `TN-GATE-APPROVE-NOT-EVIDENCE`, `TN-GATE-SELF-WAIVE` (the claim's rule) | rule (`severity: "error"` in `enforce`, `"advise"` in `advise`) | 1 in `enforce`, else 0 |
| `TN-REPORT-MISSING`, `TN-REPORT-MALFORMED`, `TN-RECORD-BUNDLE`, `TN-RECORD-TIP`, `TN-LOCK-MISMATCH`, `TN-POLICY-BRANCH`, `TN-POLICY-LEVEL-UNAVAILABLE`, `TN-POLICY-ALPHA0-CAP`, `TN-BUDGET-WARN`, `TN-SPEC-INFERRED`, `TN-SUBJ-DIRTY`, `TN-EV-ORPHAN`, `TN-DEC-STALE`, `TN-DEC-EXPIRED`, `TN-DEC-AMBIGUOUS`, `TN-MIG-LEGACY` | warning, shown as degraded | 0 |

**Alpha.1 contract diagnostics.** Fix text stays in the message templates linked above.

| Code | Exit | Message |
|---|---|---|
| `TN-BACKTEST-INCOMPLETE` | 1 | Backtest cohort has incomplete coverage ({coverage} / {cohort_size} PRs). |
| `TN-DEC-ACTOR` | 1 | Forge actor {actor} is not eligible to answer this request. |
| `TN-DEC-AMBIGUOUS` | 0 | Unqualified reply matches {count} open decision requests. |
| `TN-DEC-CONFLICT` | 1 | Competing decision choices ({choices}) leave request {id} unresolved. |
| `TN-DEC-EXPIRED` | 0 | Decision reply arrived after request {id} expired at {expires_at}. |
| `TN-DEC-KEY-REVOKED` | 1 | Signing key for actor {actor} was revoked at {revoked}. |
| `TN-DEC-SELF-VERIFY` | 1 | Actor {actor} cannot approve their own pull request at level {level}. |
| `TN-DEC-STALE` | 0 | Reply targets evaluation {actual}, but current evaluation is {expected}. |
| `TN-EV-CROSS-WORK` | 1 | Event {id} references predecessor {prev} from another work item. |
| `TN-EV-CYCLE` | 1 | Event {id} participates in a cycle or self-link. |
| `TN-EV-DUP` | 1 | Duplicate event ID {id} has conflicting content. |
| `TN-EV-NO-CREATE` | 1 | Work item {work} has no valid unique creation event. |
| `TN-EV-ORPHAN` | 0 | Event {id} references unknown predecessor {prev}. |
| `TN-EV-RESOLVE` | 1 | Resolution {id} omits one or more active conflict heads. |
| `TN-GATE-APPROVE-NOT-EVIDENCE` | 1 in enforce, else 0 | Approval cannot satisfy evidence claim {claim}. |
| `TN-GATE-CLAIM` | 1 in enforce, else 0 | Claim {claim} is {state}. |
| `TN-GATE-CONFLICT` | 1 in every mode | Work item has unresolved event conflicts ({ids}). |
| `TN-GATE-FROZEN` | 1 in every mode | Work item is frozen. |
| `TN-GATE-REVIEW` | 1 in enforce, else 0 | Review is incomplete or requires adjudication ({reason}). |
| `TN-GATE-SELF-WAIVE` | 1 in enforce, else 0 | Actor {actor} cannot waive claim {claim} broken by their own change. |
| `TN-GATE-STOP` | 1 in enforce, else 0 | Stop threshold reached: {reason}. |
| `TN-GATE-TRUST` | 1 in enforce, else 0 | Protected trust-surface claim {claim} is not satisfied. |
| `TN-GATE-UNKNOWN` | 1 in every mode | Policy applicability is unknown because {missing} is missing. |
| `TN-MIG-LEGACY` | 0 | File {path} kept the legacy value at {pointer} only in the import snapshot. |
| `TN-POLICY-INCOMPATIBLE` | 1 in every mode | Claim requirements for {claim} have no compatible intersection. |
| `TN-POLICY-RULE-DECISION` | 4 | Promoting rule {rule} to {mode} requires an approved change-policy decision. |
| `TN-RECORD-TIP` | 0 | Records ref tip drifted from {expected} to {actual} during board read. |
| `TN-SCHEMA` | 1 | File {path} failed {schema} schema validation at {pointer}. |
| `TN-SUBJ-DIRTY` | 0 | Working tree has uncommitted changes. |
| `TN-USAGE-REF` | 2 | The git ref is invalid. |

## 14. Loops

`kit/schemas/loop.json` (CP-0049) validates `{loop, kind, applies, limits, steps}`. `kind` is `station|fix`. Require `applies: {station, lanes}` and `limits: {rounds?, steps?}`. Supplied caps are positive integers. The consumer defaults to 5 rounds and 20 steps (OD-2) without changing the source.

Each step has an ID and one of `agent|script|human_gate|set|route`. A route requires all three `on` keys `advance`, `refuse` and `human-gate`. A route target is a string or `{if, goto, else}`.

The schema checks structure. `tenet check --pack` checks existing targets, counter direction, backward `fix:<id>` references and `stop` first at each human gate. Step fields, assignment and result records, and the worked `define` and `build` loops are in [agents §5](agents.md#5-loops). Assignment input `trust` is a nonempty pack-defined string. Assignment and result `attempt` and assignment `budget_tokens` are integers from 1 through 2^53−1, inclusive.
