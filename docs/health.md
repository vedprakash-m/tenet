# Health indicators

Tenet health indicators compare the tested change with a committed baseline. They report holding, improved or regressed conditions instead of treating any analyzer result as an independent pass or fail.

## Current status

The core health indicator evaluator is built:

- baseline and report schemas;
- `observe`, `advise` and `enforce` modes;
- scalar, finding-set and architecture indicators;
- changed-file and changed-line scope;
- waivers and tamper checks.

Additional health features have different status:

| Feature | Status |
|---|---|
| Matrix and multi-run reduction | Implemented in the evaluator and tests; it needs a protected, complete CI setup before every result has enforce credit. |
| Automatic baseline tightening | Added in 0.4.6, off unless `health.auto_tighten: true` ([owner controls](owner-controls.md#automatic-health-limits)). Not tried on a live project. |
| Paired-hunk finding ratchet | Implemented and tested for opted-in finding indicators; it is not enabled for every finding. |
| 30-day durability view | `tenet board --durability` shows cohorts and gaps for the paths of your health areas. |
| Merge safety report | Built in 0.4.5 and connected to live merge-queue runs in 0.4.6. The proof card says whether what was checked still holds, including when the default branch has moved. At `verify` or `assure` with `health-ratchet` enforced, the check fails if that basis changed or cannot be read. Otherwise it only reports. Live GitHub proof remains pending. |
| Merge-time atomicity | Not built. Tenet does not itself stop or make a merge. |
| Protected runner supervision | Built in 0.4.4 for checks that use Tenet's own checker: Tenet confirms that every expected file was analyzed. Each such check covers one scope and needs its checker pinned. Checks from other tools are not supervised. |

## Repository health on main

[PR 236](https://github.com/vedprakash-m/tenet/pull/236) is merged. It turns health on for this repository in **advisory mode**:

- `rules.health-ratchet` is `advise`;
- the repository stays at `level: observe`;
- the `src` area has coverage, cognitive-complexity and architecture-cycle indicators;
- every indicator has `mode: advise`;
- no health indicator is `enforce`.

The repository does not block on these health findings today. Advising means Tenet reports what could block if the rule is promoted later.

The committed baseline is `.tenet/health-baseline.json`:

- coverage as a scalar result;
- cognitive complexity as a finding-set result;
- architecture cycles as a finding-set result.

`scripts/health-report.mjs` turns coverage, complexity and module-graph data into a health report. The baseline and report script are active main-branch setup, but live enforcement remains not built.

Health diagnostics now lead with the plain-word result. Error codes stay in parentheses after the result, for example: `X in area regressed (TN-HEALTH-REGRESSED)`. This wording is maintained by [PR 245](https://github.com/vedprakash-m/tenet/pull/245).

## Indicator inputs

An indicator declares:

- an area;
- a check;
- a kind: `scalar` or `finding_set`;
- a scope;
- an optional rule mode;
- a baseline limit or allowance.

Tenet reads the check report and tool identity from the pinned target policy. It does not trust report-declared tool identity or thresholds. The main report formats are:

- `tenet-health-json`;
- SARIF;
- LCOV;
- Cobertura.

`tenet-health-json` and SARIF can provide enforceable results. Raw LCOV and Cobertura results are advisory only; they do not earn enforce credit.

## Baseline and ratchet

The committed baseline is `.tenet/health-baseline.json`. It contains a limit or allowed finding count for each applicable indicator. Tenet reads the baseline from the pinned target commit, not from the change under review.

A scalar indicator compares a current ratio or count with the baseline. Tenet uses exact rational arithmetic and the declared tolerance. An improved result can improve or hold the indicator according to the pinned direction.

A finding-set indicator compares exact findings in scope. The baseline allows a fixed count for each fingerprint. `max_new` sets how many unallowed findings may appear.

The baseline prevents an indicator from becoming weaker accidentally. Missing baselines, report configuration drift and incomplete coverage return a health or gate finding. A result below its previous allowance can be reported as `baseline stale`.

## Modes

Modes answer what Tenet does with a result:

- `observe` records the result.
- `advise` reports what enforcement would have blocked.
- `enforce` can block when the indicator applies.

The effective mode is the least strict of the health ratchet rule, the indicator mode and the report's capability. Some inputs are intentionally capped at `advise`, including:

- scalar indicators with touched or sampled populations;
- finding indicators scoped to touched lines unless paired-hunk evidence is opted in;
- raw LCOV and Cobertura reports.

An enforced indicator is required when a lane requires it or it applies to the change. Missing, malformed or failed required checks become gate findings. Enforcement does not override repository branch protection; the repository decides whether a failed check blocks merge.

## Changed-line coverage

Tenet uses the merge base of the target and tested revisions as the diff base. It maps renamed and changed files and reports changed hunks.

For finding indicators:

- `touched_files` counts findings in changed files;
- `area` counts findings in an area;
- `touched_lines` checks findings that overlap new or changed hunks.

This is not a sample-size shortcut: a low count does not skip enforced checks. It is reported as low-sample data when the change has less than the configured minimum.

The paired-hunk ratchet can give credit to an existing finding that was edited in place. It requires:

- complete base and tested reports;
- matching target, base and tested revisions;
- an occurrence map that matches the diff;
- the same pinned check and scope.

Missing or mismatched evidence does not earn gate credit. Findings outside the matched hunks stay subject to the normal count rule.

## Waivers

A person can waive a health regression with `accept-health-regression`. A waiver must:

- name the current evaluation;
- identify the area and indicator;
- give a reason;
- name an authorized forge account;
- carry forge-verified or person-present proof;
- stay within the configured expiry window.

The default expiry is 30 days. An expired waiver is not usable. A waiver for another evaluation is stale and grants no gate credit.

At `verify` or `assure`, the change author or committer cannot waive their own regression. The lower observe/protect paths can record a labelled `self-waived` result, but that label is an observation, not a verified exception.

## Tamper checks

Tenet watches policy and baseline files, test and suppression changes, and health configuration. Changes to baseline, `tenet.yaml`, workflows, CODEOWNERS or `.gitattributes` can need a protected-surface decision.

The ratchet does not allow a check change or suppression pattern to hide a regression silently. A tamper watch appears when added lines look like disabling, ignoring or suppressing checks or when test mechanics change outside the allowed path.

## Build boundary

The core health evaluator and changed-line diff mapping are built. Matrix reduction and paired-hunk reduction are also implemented and covered by tests, but protection and live CI completeness remain separate concerns.

Automatic baseline tightening and the 30-day durability view were added in 0.4.6; neither has been tried on a live project. Merge-time atomicity is not built.

## Set a starting commit

Merge records are tracked from a commit you choose and approve. Before that, readiness is `unknown` and nothing is held. This needs health indicators configured. It has not been tried on a live GitHub project.

Tenet does not itself stop or make a merge. At `observe` and `protect` it only reports, and readiness after the start stays `unknown`. At `verify` or `assure`, with an enforced `health-ratchet` and an approved starting commit, a missing merge record that reaches 24 hours holds new express and quick pull requests in affected areas opened after that boundary. Receipts are written at `verify` or `assure`, with a [signing key](getting-started.md#configure-signing). A new starting commit cannot be approved at `assure` yet; approve it at `verify` first.

1. Upgrade to 0.4.5 or later and merge the upgrade first. Older versions reject a `tenet.yaml` with this block.
2. Make sure your entry under `owners` in `tenet.yaml` has `forge_accounts`, already on the default branch. At `verify` the approver must not be the person who opens the pull request.
3. Pick a commit on the default branch that has `.tenet/health-baseline.json`. Setup does not create this file, and Git ignores it by default. If you do not have one yet, configure health and write the [baseline](#baseline-and-ratchet) first, add it with `git add -f .tenet/health-baseline.json`, and merge it. Then get the digest of that file there (on Windows, use Git Bash):

   ~~~sh
   git cat-file blob <commit>:.tenet/health-baseline.json | sha256sum
   ~~~

4. Open a pull request that adds the block under `health`:

   ~~~yaml
   health:
     integration_anchor:
       repository: owner/name
       default_branch: main
       commit: <full commit id>
       sequence: 0
       health_floor: sha256:<digest from step 3>
       approval_pr: 1
   ~~~

5. Put the pull request's own number in `approval_pr` and push.
6. Wait for the recorder's approval request on the pull request. It names the commit and digest, and lists what is still open: unexpired waivers and known missing or conflicting receipts.
7. Before merging, an owner approves the pull request or replies with the `/tenet approve` line it shows. `/tenet pick 1` stops it.
8. Merge. The next push to the default branch starts from that commit.

To move the start, change the block in a new pull request and approve it the same way.
