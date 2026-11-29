---
tenet:
  spec: 1
  doc: tech-spec
  level: L2
  version: "0.12"
  owner: ved
sections:
  _preamble:
    state: draft
    digest: sha256:c75b8a27966fe6663b09cb22292c61effb0a82ab18c8debd0e29224f377f88e7
    flags: []
  1-files-and-identifiers:
    state: draft
    digest: sha256:08770ecb0ade9798f6c3de2ca4c488eb2bbb343cdfb13d8ef3a5fd8c8c6f30a2
    flags: []
  2-pull-request-acceptance-block:
    state: draft
    digest: sha256:076c1e3d2d208c25c3fa7f8de10151b4bdf065e139c4a5b8713a0727ecaa9355
    flags: []
  4-onboarding-files:
    state: draft
    digest: sha256:9352add2338604b50497e02e26aa13f4f3571d3267810641b1ef4118c18acfa5
    flags: []
  5-proof-card-and-board-models:
    state: draft
    digest: sha256:05388b3401084f973234b8fc4d2d0ab314683ff98e7fd1360fbe85f2545f104b
    flags: []
  6-test-reports:
    state: draft
    digest: sha256:a86cd163bf29b176796f05cf50127c81a46c6afdc971ca645d3f10cda7164ac2
    flags: []
  7-ci:
    state: draft
    digest: sha256:bcd17f1134981f757c8da69bd332e10511f9772aef49d8440aa02d4e49e29445
    flags: []
  8-commands:
    state: draft
    digest: sha256:8fbcbe7663fb212c2d22fba99cd92d320acc14b711bcbcbdd62ad0fee150f428
    flags: []
  9-mcp:
    state: draft
    digest: sha256:c7779df21621b9008d0a31adada2895830d3392577fb9ab9f805816eeeab74b6
    flags: []
  10-install-manifest-and-hosts:
    state: draft
    digest: sha256:21bf804405000f346dd8396feeb5ebb9fd07646d2474523bea4e344a641d82f6
    flags: []
  11-determinism:
    state: draft
    digest: sha256:b86fa96c8e33512eb29329f45c30d9d22dbe7bbb158bb2fa5d5888a6b7401631
    flags: []
  12-evidence-payloads:
    state: draft
    digest: sha256:f85585320ac57d89a44c5c48490f09e432f242fc9e3d5875cec7445868f4d56a
    flags: []
  13-error-codes:
    state: draft
    digest: sha256:77a8567565e36017201592fb221bee2755047639224b733ee5ac856ccacf5703
    flags: []
  14-loops:
    state: draft
    digest: sha256:327cc1e7994b84e7e8c14c9abbf37c6f80dfb74006c7864e4fcfe0aa88cc8fa4
    flags: []
  3-specification-documents:
    state: draft
    digest: sha256:398783657a1bb7628ea14b5e79b5e17312da254d317244f746497b4c5990211b
    flags: []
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

Parsing: exact `## Acceptance`/`### Acceptance`; optional `Implements:` (blessed IDs); one item per line (`- [ ] ` allowed). Missing heading returns `{implements: [], items: [], digest, problems: []}`. The block ends at the next heading or EOF; code fences are ignored. `Implements:` matches `^Implements:\s*(.+)$`, splits commas, and deduplicates/sorts in the digest. Items match `^\s*[-*]\s*(\[[ xX]\]\s*)?\[(AB-\d+)\]\s+(.+)$`; `item.text` is trimmed and digest text collapses whitespace. Missing `[AB-n]` emits `TN-ACC-MISSING-ID`; duplicate IDs emit `TN-ACC-DUP-ID` and skip repeats. `problems[]` uses `severity: "error", rule: null, file: null, line`. **Acceptance digest:** SHA-256 over RFC 8785 `{implements, items: [{id, text}]}`, with items sorted by ASCII `id`.

## 3. Specification documents

See [3. Specification documents](contracts/3-specification-documents.md#3-specification-documents). 9aab9b0 (CP-0069 trim: restore protected sections after rebase)
## 4. Onboarding files

`.tenet/onboard/inventory.json`: `{schema_version, revision, sources: {files: [{path, kind: source|config|test|doc|ci|adr|manifest|instructions, sha256, lines}], skipped: [{path, reason: env|credentials|archive|vendored|generated|excluded|binary|oversize}]}, modules: [{id, roots, languages}], tests: [{path, runner, cases}], docs: [{path, title, sections, last_changed}], owners: [{pattern, owners}], ci: [{path, commands}], size: {source_lines, areas, documentation_tokens}, layout: one-file | separate, units: [{id, paths, views}], findings: [{kind: dead-path | skipped-tests | owners-unmatched | no-test-report, path, message}], observations: {reports: [{path, sha256, runner, cases}]}}`. `documentation_tokens` is `ceil(total doc and adr characters / 4)`. Apart from `observations`, inventory is deterministic over `(HEAD, working tenet.yaml)`. `observations.reports` reads working `.tenet/reports/*` and `checks[].report_path`; report names use `sha256`, suppressing `no-test-report` when non-empty; tracked reports remain in `sources.files`.

`.tenet/onboard/interview.json` (written by the agent): `{questions: [{id, text, answer, answered_at}]}`.

`.tenet/onboard/assignment.json`: `{schema_version, inventory, skill: "draft-specs", project_kind, views: [vision, requirements, design, experience, plan], layout, units, question_limit: 10, questions: {project_kind: [question], generic: [question]}, output: {paths}, rules: [no intent from code alone, every observed or documented statement cites, never resolve a conflict, never bless]}`. `questions.project_kind` serves the detected kind; `questions.generic` is always present. Each set has at most 10 questions. Ask at most `question_limit`, with kind questions first, then non-repeating generic questions.

## 5. Proof card and board models

**Proof card** (`kit/schemas/proof-card.json`): `{schema_version, evaluation_id, tested: {commit, kind: merge-candidate|head, head, base}, acceptance_digest, requirements: [{id, excerpt, state, recorded, flags, why: implements|cited-code-changed|text-changed|same-area, tests: {expected, passed, failed, skipped, not_run}}], items: [{id, text, result: passed|failed|not-run|no-test|skipped, coverage: confirmed|not-confirmed, tests: {expected, passed, failed, skipped, not_run}, names: [full_name], authorship: written-here|tag-added-here|unknown, first_failure?}], tests: {report: ok|missing|malformed, total, passed, failed, skipped, failing: [full_name]}, weakening: {found, by: [{finding, file, names}], not_checked: [language]}, workflow_changed, protected: [path], blessings_changed: [{doc, section, blessed_by, commit_author}], deltas: [{doc, added, modified, removed}], health?: {totals: {holding, improved, regressed, waived, unknown, n_a}, sections: {blocking_regressed, tamper_watch, stale, config_changed, unknown, waived, advisory_regressed, improved, holding}}, tamper?: [path], overflow_ref?: string, rules: [{rule, mode, would_block, reason}], badge: advisory|verified-on-ci|intent-not-yet-blessed, why: [{text, class: checked|judge|host|not-tenet}], degraded: [reason]}`. `rules` keeps only `would_block === true` (pack order). `renderCard(model)` emits LF lines in order (UX Part 1A; templates in `plan/alpha.0b.md` CP-0051): (1) `### Tenet proof · <tested.commit.slice(0, 6)> (<merge candidate|head>) · <advisory|verified on CI|advisory · intent not yet blessed>`; (2) `Your intent this change touches` (non-`same-area`, then collapsed `same-area`); (3) `Acceptance` (or `! no acceptance items`); (4–6) `Tests … · … · …`, optional `Health:` / `! Tamper watch:` / sections (`overflow_ref` `proof/<work>/<evaluation_id>/<run_id>-<attempt>-card.md` on `refs/tenet/records` over `60,000` chars, [health.md](health.md)), optional `Blessings changed:`; (7) `Spec deltas:`; (8) `Would have blocked:`; (9) `Degraded:` and `Why:`. Goldens: `pkg/conformance/card{,s}/`.

**`board.json`** (`schema_version` 1; `--since <rev>` returns changes only; `specs` uses the §3 specification set): `{schema_version, as_of, read: {main, branches, records}, pack: {phases}, specs: [{path, section, level, state, flags, recorded?}], pending_blessings: [{path, section, conflicts, open_questions}], spec_debt?: [{kind: broken-citation|untested-requirement|over-budget, path, id: string|null, message}], items: [{id, title, lane, station, status, branch, age, depends_on, replay, lease, next_actions: [{who, action, reason, command, dispatch?}], claims: {applicable, satisfied, waived, unsatisfied}, guarantee, cost: {amount, unit, status: known|estimated|unavailable, source}}], decision_queue, review_queue, campaigns, active_runs?, areas: [{name, owner, promises, health, readiness, quarantined, waivers}], conflicts, flow, escalations}`. Alpha.0 fills `as_of`, `read` (`{main: <default branch commit|null>, branches: [], records: null}`), `specs` (`recorded` when `blessed`), `pending_blessings`, and `spec_debt`. **Proposal · CP-0066 AB-A11.** Resolve `read.main` from the local `origin/HEAD` ref when available, then known local or remote-tracking default-branch candidates. Use `null` if none resolve. The working-tree view's header separately names the checked-out branch and its commit. **Proposal · CP-0067, L-0043 OD-10 to OD-12.** Alpha.1 (CP-0008) only adds fields, so `schema_version` stays 1: `items[]` gain `justified_station`, `tentative` and `self_accepted`; top level gains `modes`, `friction`, `findings` and `since`; `conflicts` becomes `[{work, heads}]`. `flow` covers a rolling 30-day window, and each metric is `{value, unit, sample_size}`, with median and 85th-percentile objects where a metric is a duration; no person is ranked. `campaigns` lists recorded campaigns read-only.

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

Message and fix text for every code: [messages.md](messages.md).

| Codes | Kind | Exit |
|---|---|---|
| `TN-USAGE-*`, `TN-USAGE-REF`, `TN-USAGE-BUDGET`, `TN-BLESS-NO-TTY`, `TN-INIT-NO-TTY`, `TN-REMOVE-NO-TTY` | usage | 2 |
| `TN-ENV-NODE`, `TN-ENV-GIT`, `TN-ENV-NO-COMMIT`, `TN-ENV-NOT-GIT`, `TN-ENV-OFFLINE`, `TN-ENV-REGISTRY`, `TN-POLICY-MISSING` | environment | 3 |
| `TN-POLICY-LOOSEN`, `TN-POLICY-INCOMPATIBLE`, `TN-POLICY-RULE`, `TN-POLICY-RULE-DECISION`, `TN-INIT-EXISTS`, `TN-BLESS-OPEN-CONFLICT`, `TN-BLESS-INFERRED` | policy refusal | 4 |
| `TN-SCHEMA`, `TN-POLICY-SCHEMA`, `TN-BACKTEST-INCOMPLETE`, `TN-SEALED-DIRTY`, `TN-PATH-ESCAPE`, `TN-SPEC-NO-FRONT`, `TN-SPEC-DUP-SECTION`, `TN-SPEC-DUP-ID`, `TN-SPEC-MISSING-ID`, `TN-SPEC-REQ-META`, `TN-SPEC-BLESSED-COPY`, `TN-SPEC-UNCOVERED-VISION`, `TN-KIT-EDITED`, `TN-KIT-INVALID`, `TN-KIT-MISSING`, `TN-LOCK-INVALID`, `TN-LOCK-MISSING`, `TN-EV-DUP`, `TN-EV-CYCLE`, `TN-EV-CROSS-WORK`, `TN-EV-NO-CREATE`, `TN-EV-RESOLVE`, `TN-DEC-ACTOR`, `TN-DEC-CONFLICT`, `TN-DEC-KEY-REVOKED`, `TN-DEC-SELF-VERIFY`, `TN-ACC-MISSING-ID`, `TN-ACC-DUP-ID`, `TN-INTERNAL` | structural | 1 |
| `TN-CITE-FILE`, `TN-CITE-RANGE`, `TN-CITE-HEADING`, `TN-CITE-TEST` (rule `citations-valid`); `TN-BUDGET` (`budget`); `TN-WEAK-*` (`tests-not-weakened`); `TN-PROTECTED` (`protected-surfaces`); `TN-ACC-UNPASSED` (`acceptance-passed`); `TN-HEALTH-*` (`TN-HEALTH-BASELINE`, `TN-HEALTH-CONFIG-CHANGED`, `TN-HEALTH-INCOMPATIBLE`, `TN-HEALTH-PROVENANCE`, `TN-HEALTH-REGRESSED`) and `TN-WAIVER-EXPIRED` (`health-ratchet`); `TN-GATE-*` (`TN-GATE-SELF-WAIVE`, the row's rule) | rule (`severity: "error"` in `enforce`, `"advise"` in `advise`) | 1 in `enforce`, else 0 |
| `TN-REPORT-MISSING`, `TN-REPORT-MALFORMED`, `TN-RECORD-BUNDLE`, `TN-RECORD-TIP`, `TN-LOCK-MISMATCH`, `TN-POLICY-BRANCH`, `TN-POLICY-LEVEL-UNAVAILABLE`, `TN-POLICY-ALPHA0-CAP`, `TN-BUDGET-WARN`, `TN-SPEC-INFERRED`, `TN-SUBJ-DIRTY`, `TN-EV-ORPHAN`, `TN-DEC-STALE`, `TN-DEC-EXPIRED`, `TN-DEC-AMBIGUOUS` | warning, shown as degraded | 0 |

## 14. Loops

In [agents.md §5](agents.md#5-loops): the loop format, step kinds, assignment and result records, static checks and the worked `define` and `build` loops.
