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
    digest: sha256:46e820a51d063d6e0b0c6401d26c2a209f59f7e8620182033a9cf312b892302b
    flags: []
  2-running-checks:
    state: draft
    digest: sha256:cee418bee009413f5a6db4035afb1c7baab3503ff2b7a39de372d37d89045286
    flags: []
  3-workflows:
    state: draft
    digest: sha256:fedf9a748bc17e53f5f224aec7e8afe95060ab6f6780577257a109317af6c535
    flags: []
  4-records-ref:
    state: draft
    digest: sha256:5c5d47c039fe2d3d9911d0cb1e33dae748c3c6adb71052dddee7a06dbe5cb71b
    flags: []
  5-verify-sealed-tests-and-signed-records-alpha2-on:
    state: draft
    digest: sha256:63b57d9bc623da06188638731b70b602467fc175262d7a8e7d801bd4da2d5841
    flags: []
  6-decisions-and-proof:
    state: draft
    digest: sha256:affe8479bde2bee84b3f57c674cf7cff5582ce18c7ee00cb47928f10cac41b15
    flags: []
  7-trust-observations-and-guarantee-levels:
    state: draft
    digest: sha256:dad2d348957a0f175c6e287e5be894e6b56479afb894137d11fc818497a6b72b
    flags: []
  8-safe-failure:
    state: draft
    digest: sha256:50a4f85f0d42fd038c8d80d04d1ff61a030d67e14738c6a30d42bcf188c739a5
    flags: []
  9-release-procedure:
    state: draft
    digest: sha256:a2edca4ab67d63bb3f5adf8d2fc47bfa7a18d7b49e285de268dceb643031eedb
    flags: []
  10-outcomes:
    state: draft
    digest: sha256:a81d5be18b4b6a246ae32f078c91b667e2837ea5eaeb1f81b765ab3307f2abd5
    flags: []
  1-one-shape-for-every-release:
    state: draft
    digest: sha256:47404bb84084c1f62c05913e4c7d74902aa0bc10a03c39b5de6c3e1109cac1f4
    flags: []
---
# Tenet technical specification: CI, verification and authority

> Level L2 · Version 0.12 · Part of [tech-spec.md](../tech-spec.md) · Status: **draft, awaiting the Owner's approval** · Budget: 6,000 tokens · Split from `tech-spec.md` §7.2–§7.6 and `contracts.md` §7 under the rollover rule (L-0024) · Previous version: `archive/specs/tech-spec/ci.md@0.11.md`

**Context card.** Releases use one CI shape (DEC-48). GitHub is the reference binding; the kernel names signed provenance, merge status and attributable decisions. If `workflow_run` cannot deliver CP-0040's event table, fall back to one job that posts the card and writes records only on `push`.

**Words used here.**
- **Test job:** runs the change's code; holds no write token.
- **Recorder:** never runs the change; posts the card and keeps the records.
- **Attest job:** the recorder at `verify`, which signs.
- **Sealed test job:** the test job at `verify` (no secrets, network denied).
- **Bundle:** what the test job hands the recorder.
- **Evaluation:** one set of inputs (contracts §1).
- **Run:** one attempt at an evaluation.

## 1. One shape for every release

See [1. One shape for every release](ci/1-one-shape-for-every-release.md#1-one-shape-for-every-release).
## 2. Running checks

1. Read `tenet.yaml` from the target (`git show <base>:tenet.yaml`). At `observe` and `protect`, PR-added checks are `"proposed check · approve tenet.yaml to pin"`; for changed commands, run the base command and note that the change takes effect after merge. A passing base check makes the note informational. At `verify`, unpinned checks never run.
2. Create `.tenet/reports/`.
3. From the repository root, run each check's `setup`, then `run`. CI runners use `bash -eo pipefail -c` (locally, `bash` or the platform shell) within `timeout_minutes` (default 30). Locally, `tenet verify --local` runs checks against the default branch's merge base (the base `tenet.yaml` when present, else the working tree), with no event file or network, and prints a local preview proof card.
4. `report_from: stdout` captures standard output as UTF-8 into `.tenet/reports/<name>.<ext>`; `file` (default) reads `report_path` (default `.tenet/reports/<name>.xml` or `.json`).
5. Read the report whatever the exit code (ALG-08 says how the exit code and the cases combine). With no report it is `TN-REPORT-MISSING` and the check fails.
6. Write `tenet-bundle/` (not a dot-folder): `bundle.json` `{schema_version, run: {id, attempt, workflow, job, index}, pr?, tested: {commit, kind, head, base}, checks: [{name, exit_code, outcome, duration_ms, report, report_sha256, inputs, config_digest?, complete?, missing_metadata?}]}` plus the reports (`tool` comes from `<base>` `tenet.yaml`; raw `lcov`/`cobertura` name `missing_metadata`). `exit_code` and `duration_ms` may be null.

**Check categories and mutation evidence (CP-0036).** `report: mutation` admits the open mutation-testing-report-schema JSON (file or stdout); it is not a test-report kind. The raw report stays in the bundle and the recorder reads it again. Mutation data is advisory; it never enters test-case totals or acceptance. A missing or malformed mutation report is named as advisory without failing a successful process. A mutation check with `matrix` is refused rather than adding overlapping populations.

**What `init` writes.**
- **The test command:** synthesized under `checks.test` ( picking the first matching runner in contracts §6 table order) with the reporter flags of contracts §6, never `npm test -- …`.
- **Setup:** the shell `run:` steps before the test step in the project's CI workflow, else this table (`uses:` toolchain steps stay in the workflow).
- **Toolchain:** the project's version files (`.nvmrc`, `.python-version`, `go.mod`), else the runner default.

| Found | `setup` |
|---|---|
| `package-lock.json` | `npm ci` |
| `pnpm-lock.yaml` | `corepack enable && pnpm install --frozen-lockfile` |
| `yarn.lock` | `corepack enable && yarn install --immutable` |
| `uv.lock` | `pip install uv && uv sync --all-extras --all-groups`; a synthesized pytest command then starts with `uv run --no-sync` |
| `pyproject.toml`, else `requirements.txt` | `pip install -e ".[test]"` when `pyproject.toml` declares the `test` extra, `pip install -e . pytest` when it does not; else `pip install -r requirements.txt` |
| `go.mod` | `go mod download` |
| `pom.xml`, `build.gradle` | none |

**Where tests run** (`ci.mode`). `init` chooses **existing-CI** only when a CI job runs the detected test command and already writes a supported report (its path becomes `report_path`), or the user approves adding the reporter setting: `PYTEST_ADDOPTS`/`NODE_OPTIONS` in `env`, or flags on `run`. It adds `tenet-tests` (or `tenet-tests-2`, … on collision) while preserving step IDs, `services`, and `strategy.matrix`. Reusable workflows, declined edits (without explicit consent under `--yes`, do not edit a non-reporting job), or unmet conditions use Tenet's test workflow (`ci_mode: "tenet-workflow"`). The preflight states the choice and reason.

```yaml
# tenet:begin v<version>
- if: always()
  uses: actions/setup-node@<pinned sha>    # node-version: 22
  with: {node-version: "22"}
- if: always()
  run: npx -y @vedprakash-m/tenet@<locked> verify --bundle
  env: {TENET_TEST_OUTCOME: "${{ steps.<id>.outcome }}"}
- if: always()
  uses: actions/upload-artifact@<pinned sha>
  with: {name: "tenet-bundle-${{ github.job }}-${{ strategy.job-index }}", path: tenet-bundle/, if-no-files-found: error, retention-days: 7}
# tenet:end
```

## 3. Workflows

Actions are pinned by commit SHA (the tag in a comment). Event fields never appear inside `run:`; commands read them from the event file.

`.github/workflows/tenet-tests.yml` (when Tenet runs the tests):

```yaml
name: Tenet tests
on:
  pull_request: {types: [opened, synchronize, reopened, ready_for_review]}
  push: {branches: [<default branch>]}
permissions: {contents: read}
concurrency: {group: "tenet-tests-${{ github.ref }}", cancel-in-progress: true}
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@<pinned sha>
        with: {fetch-depth: 1}
      - uses: actions/setup-node@<pinned sha>
        with: {node-version: "22"}
      - <toolchain step>
      - run: npx -y @vedprakash-m/tenet@<locked> verify --run-checks
      - if: always()
        uses: actions/upload-artifact@<pinned sha>
        with: {name: "tenet-bundle-${{ github.job }}-0", path: tenet-bundle/, if-no-files-found: error, retention-days: 7}
```

`.github/workflows/tenet.yml` (the recorder, always written):

```yaml
name: Tenet recorder
on:
  workflow_run: {workflows: [<test workflow name>], types: [completed]}
  pull_request_target: {types: [edited]}
permissions: {contents: write, checks: write, pull-requests: write, actions: read}
concurrency: {group: "tenet-record-${{ github.event.workflow_run.head_sha || github.event.pull_request.head.sha }}", cancel-in-progress: false}
jobs:
  record:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@<pinned sha>
        with: {fetch-depth: 1}
      - uses: actions/setup-node@<pinned sha>
        with: {node-version: "22"}
      - run: npx -y @vedprakash-m/tenet@<locked> verify --record
```

Both read `tenet.lock` from target (`base.sha`, else `event.before` or default-branch `HEAD`), install with `npm install --no-save --ignore-scripts` (for `x-integrity-source: "local"`, via registry, workspace `node_modules`, or repo/release `.tgz`), verify tarball `sha512` (registry) or installed-file `sha512` (local), and mark local locks advisory (`verify`/`assure` refuse). When the base branch commit was read and has no `tenet.lock`, `tenet.yaml` or `.tenet/`, the test workflow passes with a message, checks nothing and uploads no bundle, so nothing is reported verified; any other missing lock fails.

**Forge event triggers (alpha.1, L-0043 OD-8).** The recorder runs from the trusted workflow. Capture jobs have no secrets and neither check out nor execute pull-request code. The recorder reads the tested revision as data. CP-0019 verifies each lifecycle and decision trigger and its trusted token in the sandbox.

| Event | GitHub trigger (non-normative) | Permissions | Capture key | When missing or degraded |
|---|---|---|---|---|
| Ready for review, converted to draft, closed | `pull_request_target: {types: [ready_for_review, converted_to_draft, closed]}` in `tenet.yml` | the recorder's | `{repository, pr, action, head_sha, at}` | no state change; the board shows the observation as missing |
| Native review (submitted, edited, dismissed) | `pull_request_review` in a no-secret capture workflow; the recorder reads it through `workflow_run` | capture: `contents: read`; recorder: its own | `{repository, review_id, submitted_at, content_digest}` | an observation only; no decision |
| `/tenet` reply comment (created, edited) | `issue_comment` in the same capture workflow, then `workflow_run` | as above | `{repository, comment_id, updated_at, content_digest}` | an observation only; no decision |

Each recorder key includes the capture key’s source identity (`{repository, review_id}`, `{repository, comment_id}`, or `{repository, pr, action, head_sha, at}`), with `at` taken from the forge’s own event time in the trusted payload, and a redelivery reuses the original binding so one forge event produces at most one record and distinct events stay distinct.

For lifecycle events, `data.forge.delivery` is the trusted workflow’s run ID. A rerun of the same run is exact redelivery. Record the attempt in `data.forge.attempt` for diagnosis only. The recorder key carries the source identity and run ID. Look up the original record by source identity across runs before appending.

**GitHub mapping (non-normative).** Use `GITHUB_RUN_ID` for `delivery`, `GITHUB_RUN_ATTEMPT` for `attempt`, and the payload's `pull_request.updated_at` for `at`.

A forge event may move existing work only to a destination the selected pack defines as legal for that event. Otherwise record an observation and leave state unchanged. Only `work.created` starts work. A forge event for an unknown item is an observation.

**`verify --record` steps.**
1. **Find the change.**
   - `workflow_run`: use `workflow_run.pull_requests`; else paginate open PRs matching `head.sha` (covers fork PRs and shared heads); none means a default-branch push.
   - **Proposed, needs Owner approval.** With a nonempty delivered PR list, resolve each distinct PR and keep only those whose current head equals the run's head. If every lookup succeeds and no head matches, stop before bundle download or evaluation. Apply the stale-delivery outcome in §10. Evaluate any matching PRs as usual. A failed lookup remains an error.
   - `edited`: reuse latest bundle for `head.sha` (if absent: "waiting for tests"; if expired: "tests from <date> expired · push or re-run").
2. **Accept bundles.** List triggering run artifacts via API and download each `tenet-bundle-*` (up to 3 retries; failures emit "not checked: N of M bundles unavailable" and never report partials as complete, per Spike B `503 Egress`). Accept only from the policy test workflow for this repo and head SHA, bounded at `50 MB` per bundle, `20,000` cases, depth `64`, no symlinks/absolute paths/`..` (else `TN-RECORD-BUNDLE`, naming unavailable conclusions). Matrix bundles take worst status per case.
3. **Read the change as data.** Load policy/lock from `<base>` (fallback `base^` with §10 degraded note). Fetch `origin refs/pull/<n>/head refs/pull/<n>/merge` (`--no-tags --filter=blob:none`; note `merge-candidate-stale` if merge ref moved). Check out tested commit in a temp worktree without executing it.
4. **Evaluate:** parse acceptance block from `pr.body` (0.1.0 fallback: named packet `definition.md`, agents.md §5), run `tenet check --ci --base <base>`, ALG-08, ALG-09, ALG-14, ALG-07 rules, and compute evaluation ID.
5. **Post check run** `Tenet` on **head** SHA per §10 ($N > 1$ PRs sharing `head`: `Pull request #<number>\n` header, budget $\lfloor(60,000 - \text{overhead})/N\rfloor$, worst conclusion). Shed order at `60,000` chars: same-area requirements, passing test lists, passing requirements; failing items, weakening, protected files, blocking health lines ([health.md](health.md)) and "would have blocked" are never shed (overflow writes full card to `refs/tenet/records` `overflow_ref` keeping conclusion, or `renderCheckSummary` throws `RangeError`).
6. **Append records** (§4).

Alpha.0 closed-unmerged PRs stop at their last evaluation. **Merge queues** (L-0032): alpha.1 records candidates. Alpha.2 verifies the exact candidate (kernel §5). 0.1.x adds full evidence and quarantine.

## 4. Records ref

`refs/tenet/records`:
- `proof/<pr or main>/<evaluation_id>/<run_id>-<attempt>.json` (immutable)
- `proof/<pr or main>/latest` (forward-only by run start time)
- `rules/<yyyy-mm>.jsonl` (`{evaluation_id, run, pr, rule, mode, would_block, at}` per run/rule)
- alpha.1+: `works/pr-<n>/events/<id>.json`, `decisions/<id>.json`, `board/board.json`. **Proposed, needs Owner approval:** [verified outcomes](ci/verified-outcomes.md#verified-outcomes) says who writes the work events and the board
- alpha.1+: `observations/pr-<n>/<id>.json`, where `<id>` is the SHA-256 hex of RFC 8785 `{repository, pr, action, head_sha, at}` from CI §3. The record is `{kind: "forge-observation", schema_version: 1, data: {reason: "no-work-stream"|"stale-forge-event"|"illegal-destination", forge}}`, with `forge` equal to CP-0007's `data.forge` object. `readProofRecord` reads it. The board shows these observations (CP-0008), and proof retention applies: 30 days unless referenced by `works/` or `decisions/`.
- alpha.1+: immutable decision requests at `decisions/requests/<request_id>.json`, presentations at `decisions/presentations/<id>.json`, and decision observations (including not-useful replies) at `observations/pr-<n>/<id>.json` with `kind: "decision-observation"`. Presentations pin the request, work, evaluation, commit, visible source ID and presentation time. Decision observations follow forge observation retention.
- `attribution/<integration commit>.json`: together with the close of a merged change, verified or not, the recorder writes this one file, which never changes afterwards, in every project; there is no setting to turn it off. It says who selected, authored, reviewed, authorized and released the change, by kind only: `agent`, `person` (an owner account acted, not proof of a human) or `null` for unknown. Selection is always unknown today. It also holds the work id and type, the agent card digest and whether the change was edited after its result. No account or person name is stored. A missing file means unknown; failing to write it is logged and changes neither the kept results nor the check. `tenet board` counts the outcomes it shows by author kind when at least one of them has this information.

**Writing:** idempotent by path (identical content no-op, conflict refused); git plumbing (`hash-object`, `mktree`, `commit-tree`, `update-ref`, committer `tenet-recorder`, message `tenet: <kind> <id>`, no working tree touch); retries rejected pushes up to 8 times with 0.5–3 s jitter (final failure shows "results not kept", `failure` at `verify` per §10). **Retention:** alpha.0 keeps all runs; alpha.1+ on each new month `rules/` file prunes `proof/<work>/<evaluation_id>/<run>-<attempt>.json` older than 30 days unless referenced by `latest`, `decisions/`, or `works/`. Not fetched by default (`tenet board --fetch`).

**Records reader authority.** `board --fetch` stages the incoming records tip and advances the locally kept tip only if it is unchanged or a descendant of the previously kept tip. If continuity cannot be proved, refuse the update and keep the previous tip. A first fetch provides records history but grants no publisher authority.

**Current proof.** `board` reports current proof as unknown unless trusted inputs supply the expected repository, pull request and head and authenticated evidence binds all three to the exact card. Receipt, card, subject, evaluation and signing authority must agree. A fork may be the tested source, but it cannot establish publisher authority. A valid card for an older head remains history and carries no current verification or authorization credit. A board without an independent current subject shows the stored card as history. Readers use locally available evidence and already authorized inputs. They make no additional network reads under R-080. The same check in `verify` is not built yet. Until it is, a decision recorded there is not authenticated against the card.

## 5. Verify: sealed tests and signed records (alpha.2 on)

**Sealed test job:** no secrets, read-only, network denied, allowlisted variables, no shared cache, recorded runner image. It computes the subject before and after each check; changed tracked files make the check inconclusive (`TN-SEALED-DIRTY`). It passes only on exit 0 with a valid report.

**Attest job** (recorder at `verify`): no cache; recompute the subject; accept only the named test workflow run for the same head SHA (check `workflow_run` run ID against the bundle); evaluate protected paths, replay events, sign evidence/observations, and write the evidence store. It also records forge state, posts status and decisions, reads approvals, observes trust, verifies merge-queue candidates, and publishes `board.json` on main.

**Honest limit:** change code can subvert its own check. Jobs keep it away from credentials, policy and the store; independent tests, distinguishing evidence, review and external holdout cover the rest.

The protected attest job admits a health `runner_receipt` only when its canonical scope and binding match the evaluated bundle and pinned target policy. The receipt is included in the CP-0046 signed evaluation subject; it is not a separate mutable store.

**Evidence store:** every record carries a signature only the attest job can make. Defaults: public repositories use a public signing service and transparency log (Sigstore/GitHub attestations); private repositories use a protected-workflow Ed25519 secret, signed with `node:crypto`, with the public half in `tenet.yaml` (no public log without consent, V-B5). If both fail, use a verified forge OIDC token.

Records live at `refs/tenet/evidence/<subject-digest>/<id>.json`, written as in §4. Write access alone cannot forge a record; the fallback is a protected branch or separate repository writable only by the attest job.

## 6. Decisions and proof

More: [express records](ci/express-records.md), [decision replies](ci/decision-replies.md), [assure](ci/assure.md).

| Decision (name → kind) | Required strength |
|---|---|
| `change-policy`, `widen-permission`, `amend-vision`, deep-lane `release` (approve) | `person-present` at `assure`; `forge-verified` otherwise |
| `approve-spec-change`, `approve-definition`, `replace-proving-case`, `retire-obligation` (by the promise's owner), `release`, campaign approval (approve); `accept-findings`, `accept-risk`, `override`, `quarantine-check`, `accept-health-regression` (waive; `person-present` optional at `assure`, `30d` default `expiry`); `resolve-conflict` (resolve); `delegate` | `forge-verified` |

**`forge-verified`** means **attributable to the decision-maker's forge account**:
- either a native approving review whose commit is the current subject
- or a reply (`/tenet approve`, `/tenet pick <n>`, `/tenet bless <doc>#<slug>`, `/tenet not-useful <finding> <reason>`) from an account in `owners[].forge_accounts`, which binds the **evaluation** the latest card showed and is refused if that has changed. At `assure`, `/tenet approve`, `/tenet pick <n>`, and `/tenet bless <doc>#<slug>` require an `@<evaluation>` suffix; an otherwise eligible reply of one of these kinds without it is kept as an observation, reports `TN-DEC-AMBIGUOUS`, and prompts a fresh decision. `/tenet not-useful <finding> <reason>` takes no evaluation suffix; when it matches an eligible finding on the current presentation, it records feedback, not a decision.

**Recording and limits.**
- The recorder records two-factor status as `enforced`, `not-enforced` or `unobservable`.
- A pull-request author can't approve their own pull request on most forges, so from `verify` agents open pull requests as a `bots[]` identity, or the decision-maker uses the comment form.
- Below `verify` the Owner may accept their own work (`proof.self_accepted: true`), shown as `self-accepted` on the board after merge. `/tenet bless <doc>#<slug>` stores an attributed `approve` (`name: "bless-section"`, `recorded: "forge"`); `/tenet not-useful <finding> <reason>` writes an immutable `not-useful` observation (`decision: null`; rolling-30d deduped by `(work_id, indicator, fp_key)` with `minimum_sample`, `R-177`). `accept-health-regression` follows `R-203`: `verify`/`assure` self-waive refuses `TN-GATE-SELF-WAIVE`; below `verify` an owner self-waive is labelled `self-waived` (`Decision.expiry`, `0` verified credit).
- A decision by an account on a pull request its own agent session opened is flagged. Unless a host binding attests credential separation (assumption 4), `forge-verified` counts as detected.

`person-present` is an `ssh-keygen -Y` signature by a security key whose presence can be read from the signature (CP-0017). `key` and `channel` answers are advisory. An option that changes scope carries the replacement digest or returns to Define. Revoking a key is a policy change; earlier signatures stay valid.

## 7. Trust observations and guarantee levels

In [evidence.md §4](evidence.md#4-trust-observations-and-guarantee-levels), moved under the rollover rule.

## 8. Safe failure

Nothing silently passes: every degraded result is labelled on the card and the board, and what each one concludes is §10.

## 9. Release procedure

In [onboarding.md §4](onboarding.md#4-release-procedure), moved under the rollover rule.

## 10. Outcomes

**CP-0068 AC-B1 (L-0045).** When the base commit has no `tenet.yaml`, the proof card exempts only changed protected paths listed in the tested commit’s version 1 `.tenet/manifest.json` under `created`, `blocks` or `keys`. It reports one informational note for those paths. “First-time setup: protected Tenet files are expected in this pull request.” All other protected changes use the usual rule. Once the base has `tenet.yaml`, the usual rule applies to every protected path.

**CP-0068 AC-B2 (L-0045).** `skip-added` considers only conventional test paths and any extra file globs in the target check definitions’ `x-test-files` lists. Process exits in scripts do not count as test skips (ALG-09).

One table decides what every situation concludes. "Advisory" means the item, rule or card says so and nothing blocks.

| Situation | `observe`, `protect` | `verify`, `assure` | CLI `check` exit | Badge or line |
|---|---|---|---|---|
| No acceptance block, or an empty one | advisory; `acceptance-passed` would have blocked | `failure` unless the lane needs no items (`explore`) | 0 | "no acceptance items" |
| Malformed acceptance block | advisory (`degraded`: `"<code>: <message>"`) | `failure` | 1 (structural) | the parse error |
| Report missing, malformed, or with zero cases | advisory; the items become `not-run` (`degraded`: `"not checked: test report <missing\|malformed>"` or `"not checked: 0 test cases discovered"`) | `failure` | 0 | "not checked" |
| Only skipped cases | advisory; the items become `skipped` | `failure` | 0 | the skipped cases |
| Coverage not confirmed | advisory | `failure` for that item | 0 | "coverage not confirmed" |
| Non-zero exit with a passing report | the check fails; items keep their case results (`degraded`: `"check failed after its tests passed"`) | `failure` | 0 | "check failed after its tests passed" |
| CI unavailable, a check timed out, or the bundle was refused | `neutral`, "not checked" (`degraded`: `"not checked: bundle refused (TN-RECORD-BUNDLE)"` or `"not checked: check timed out"`) | `failure` | — | "not checked" |
| Signature or key unavailable | not applicable | `failure` (evidence `unsigned`) | — | "unsigned" |
| Records not kept | `neutral`, "results not kept" (`degraded` includes `"results not kept"`) | `failure` | — | "results not kept" |
| Policy or kit fails to load | `neutral`; the previous policy is used and named (`degraded`: `"policy failed to load at head; using previous policy from base (tenet.yaml)"`) | `failure` | 3 | the reason |
| Review or decision unobservable | recorded as `unknown` | the decision is asked again | — | "decision needed" |
| Optional/inapplicable health input missing/incomplete | advisory (`unknown` / `not-applicable`) | advisory (`unknown` / `not-applicable`); `enforce` failure → `failure` | 0 / 1 | `"unknown"` / `"health regressed"` |
| An enforced rule refuses (alpha.1 on) | `failure` | `failure` | 1 | "blocked" |
| Otherwise | `success`, or `neutral` when something would have blocked | `success` | 0 | the result |

At `verify` and `assure` a required control that can't run is always `failure`, never `neutral`: GitHub treats `neutral` as passing a required check (DEC-53). An override is a waiver recorded as `accepted-without-verification`.

Expired claim evidence makes the claim unsatisfied; absent an active override, the outcome is `neutral` at `observe`/`protect` and `failure` at `verify`/`assure`.

**Proposed, needs Owner approval.** A stale delivery under §3 emits `TN-RECORD-STALE-DELIVERY` once as a warning and returns exit 0 with the [contracts §8](contracts.md#8-commands) neutral command result. It publishes no forge check or proof card and writes no records or receipts. Existing checks and records stay in place.
