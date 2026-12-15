# 0.3.1 sandbox replay runbook

Use this runbook in one Owner sitting after a second GitHub identity exists and two sandboxes are available:

- **Private `tenet-sandbox`**: Ed25519 signing and private-repository replay paths.
- **Public sandbox**: synthetic content only, branch protection, CI §10 required-status conclusions, CP-0040 Spike B fork replay, and the Sigstore public-signing path.

Use `<owner>/<public-sandbox-name>` as the public-sandbox placeholder until the Owner chooses an actual repository name. Keep the private and public repository names explicit in every evidence record.

This split implements [L-0056 D4](../../ledger/L-0056-alpha2-owner-decisions.md). For the five release gates, use the [0.3.1 evidence handoff](../CP-0046-signed-evidence-and-the-two-job-verifier/0.3.1-evidence-runbook.md).

This file gives commands and evidence checks. It does not call a live forge API itself.

## Before you start

Before mutating either sandbox, confirm:

- [ ] A second GitHub identity exists and can be switched through `gh auth switch`.
- [ ] The second identity can open, review and comment on pull requests in both sandboxes.
- [ ] `tenet-sandbox` is private and the private Ed25519 signing secret is configured in a protected workflow.
- [ ] The public sandbox contains synthetic content only.
- [ ] The public sandbox has branch protection enabled for the replay branch and the Tenet required check.
- [ ] The public sandbox branch rule prevents merge without the named Tenet required check and has no owner or bot bypass.
- [ ] The public sandbox has Actions, pull-request, fork and workflow-rerun permissions enabled for the replay identities.
- [ ] For this observation, the public sandbox can run a sandbox-only workflow with `id-token: write` and `attestations: write`. Changing shipped ci §3 text or `kit/` permissions is **Proposed, needs Owner approval**.
- [ ] No token is copied into this repository or any evidence file.

## Public sandbox setup

The Owner creates or selects a public repository containing synthetic content only.

1. Create the repository as public and do not copy real source or credentials into it.
2. Enable Actions and fork pull-request workflows.
3. Add the replay branch or default branch to branch protection.
4. Add one required status check named `Tenet replay`.
5. Disable owner and bot bypasses for the replay branch rule.
6. Grant the second identity permission to open, review and comment on pull requests and to read/rerun Actions.
7. Configure the sandbox-only `tenet-sigstore-probe.yml` workflow with `id-token: write` and `attestations: write`, copy the exact `sigstore-probe.mjs` evidence helper from this Tenet revision, and record any platform refusal. Do not edit the shipped kit or ci §3 until the Owner approves the separate protected-spec change.

8. Commit this workflow to the public sandbox's default branch as `.github/workflows/tenet-replay-check.yml`. Confirm it is visible in the Actions tab before dispatching it.

   ```yaml
   name: Force Tenet replay check

   on:
     workflow_dispatch:
       inputs:
         head_sha:
           description: Pull-request head SHA
           required: true
         conclusion:
           description: neutral or failure
           required: true
           type: choice
           options:
             - neutral
             - failure

   permissions:
     checks: write
     contents: read

   jobs:
     replay-check:
       runs-on: ubuntu-latest
       steps:
         - name: Create the forced Tenet replay check
           shell: bash
           env:
             GH_TOKEN: ${{ github.token }}
             HEAD_SHA: ${{ inputs.head_sha }}
             CONCLUSION: ${{ inputs.conclusion }}
           run: |
             gh api --method POST "repos/${GITHUB_REPOSITORY}/check-runs" \
               -f name='Tenet replay' \
               -f head_sha="$HEAD_SHA" \
               -f status='completed' \
               -f conclusion="$CONCLUSION"
   ```

## Before the sitting

1. Confirm Node 22+, Git, and GitHub CLI are installed on the Owner's machine.
2. Create or select the second account. It must be a separate GitHub user.
3. In `vedprakash-m/tenet-sandbox`, grant the second account:
   - repository read and write access;
   - permission to open pull requests and submit pull-request reviews;
   - permission to read Actions and rerun workflows;
   - permission to read and write checks only if the repository administrator allows that role.
4. Add both accounts to `gh`, in separate browser sessions or with separate sign-in profiles. Keep the credential in GitHub CLI's OS credential store or the normal `GH_CONFIG_DIR`. Do not:
   - run `gh auth token`;
   - copy a token into a file in this repository;
   - add a token to `.env`, Git, a workflow, a packet, evidence or a ledger;
   - set `GH_TOKEN` for the replay.
5. Make sure the sandbox default branch has the Tenet tests, decision capture, and recorder workflows, and that no existing pull request is reused.

## Switch identities

Use two explicit `gh` account selections. Replace `<author-login>` and `<approver-login>` with the actual logins.

```text
gh auth switch --hostname github.com --user <author-login>
gh api user --jq .login
```

The printed login must be `<author-login>`.

```text
gh auth switch --hostname github.com --user <approver-login>
gh api user --jq .login
```

The printed login must be `<approver-login>` and must differ from `<author-login>`.

## CP-0019 dry run

The Owner performs these checks while no live forge action is in progress:

```text
node tenet/packets/CP-0019-decisions/replay-sandbox.mjs --identity author --repo vedprakash-m/tenet-sandbox --dry-run
node tenet/packets/CP-0019-decisions/replay-sandbox.mjs --identity approver --repo vedprakash-m/tenet-sandbox --dry-run
node --test tenet/packets/CP-0019-decisions/replay-sandbox.test.mjs
```

Pass when both dry runs print `DRY RUN: no gh command` and the test reports 3 passing tests. These commands write no evidence.

## CP-0019 author phase

**Sandbox:** private `vedprakash-m/tenet-sandbox`.

Switch back to the author account:

```text
gh auth switch --hostname github.com --user <author-login>
gh api user --jq .login
```

Run:

```text
node tenet/packets/CP-0019-decisions/replay-sandbox.mjs --identity author --repo vedprakash-m/tenet-sandbox
```

Copy the printed run ID. The script creates isolated replay branches and pull requests, waits for presentations, applies the lifecycle changes, and writes resumable state.

Evidence written:

- `tenet/packets/CP-0019-decisions/evidence/sandbox-replay/<run-id>/state.json`;
- one set of branch and pull-request identifiers in the run state;
- presentation and request data for native approval, reply approval, stale edit and ambiguous reply;
- before and after lifecycle responses for ready, draft and close.

The author phase passes only when it creates all seven scenario pull requests and all required requests appear.

## CP-0019 approver phase

**Sandbox:** private `vedprakash-m/tenet-sandbox`.

Switch to the approver account:

```text
gh auth switch --hostname github.com --user <approver-login>
gh api user --jq .login
```

Run:

```text
node tenet/packets/CP-0019-decisions/replay-sandbox.mjs --identity approver --repo vedprakash-m/tenet-sandbox --run-id <run-id>
```

The script submits the native approval and replies, waits for recorder delivery, reruns workflow attempts, and writes the comparison result.

Evidence written:

- `workflow-payloads/`;
- `trusted-token-evidence/`;
- `decision-records/`;
- `check-conclusions/`;
- `redelivery-results/result.json`;
- `latest.json`.

## Scenario pass criteria

### Native approval

Pass only when the second identity submits an approving native review for the presented evaluation and the replay records it against the exact pull-request head. A review before presentation, by the author, or after a stale head is a failure.

The evidence must show:

- the review workflow payload;
- trusted workflow-run metadata;
- a decision record bound to the presented evaluation;
- the correct check conclusion.

### Reply approval

Pass only when `/tenet approve @<evaluation>` by the second identity selects the exact historical request. A bare or mismatched reply must not approve.

The evidence must show:

- the reply payload and actor;
- the historical evaluation ID;
- the accepted decision record;
- no matching record for an incorrect evaluation.

### Stale edit

Pass only when the author edits the tested revision after the first presentation and the approver replies to the historical evaluation. The reply must be rejected as stale. The evidence must contain both evaluation facts and prove that no new approval was accepted.

### Ambiguous reply

Pass only when one pull request presents two eligible requests and the approver submits an unqualified `/tenet approve`. The reply must be rejected as ambiguous. No request may be selected by position or message order.

### Ready

Pass only when an author-created draft pull request becomes ready and the recorder writes the ready lifecycle observation. The pull request must remain unmerged.

### Draft

Pass only when an author-created ready pull request becomes draft and the recorder writes the draft lifecycle observation.

### Close

Pass only when the author closes an isolated replay pull request without merging it. The close event must produce an unmerged close outcome, not an integrated result.

### Redelivery

The approver run reruns the relevant workflow deliveries. Pass only when:

- the rerun attempt is recorded;
- records-ref tips and relevant paths are compared;
- decisions, observations and works are unchanged;
- proof paths for separate attempts are not incorrectly treated as unequal.

Stop if a request, trusted token, workflow payload, check conclusion, record, or redelivery result is missing.

## Required-status replay on a fork PR

**Sandbox:** new public sandbox containing synthetic content only.

Use this procedure for [0.3.1 gate 3](../../specs/plan/0.3.1.md#3-branch-protection-merge-blocking). For [gate 2](../../specs/plan/0.3.1.md#2-second-identity-fork-pull-request), use a separate fresh PR and capture the actual recorder check, artifact, proof, and signed receipt.

1. The second account forks the public sandbox to its personal namespace.
2. Require only the `Tenet replay` check driven by the workflow in sandbox branch protection.
3. As the second account, create a fork branch and open a pull request against the sandbox default branch.
4. Read the pull-request head SHA with `gh pr view <pr-number> --repo <owner>/<public-sandbox-name> --json headRefOid --jq .headRefOid`.
5. Dispatch the public-sandbox workflow with `neutral`, replacing `<head-sha>` with the printed value:

   ```text
   gh workflow run tenet-replay-check.yml --repo <owner>/<public-sandbox-name> -f head_sha='<head-sha>' -f conclusion=neutral
   ```

   Confirm GitHub reports the required status as satisfied and merge is **not** blocked. GitHub counts a `neutral` conclusion as satisfying a required check (DEC-53). This is the observation, not the verify-level Tenet conclusion.

6. Re-dispatch the same workflow with `failure`:

   ```text
   gh workflow run tenet-replay-check.yml --repo <owner>/<public-sandbox-name> -f head_sha='<head-sha>' -f conclusion=failure
   ```

   Confirm merge remains blocked and the required status is recorded as `failure`, not `neutral`.

7. Re-dispatch the synthetic workflow once if a new dispatch is needed, or use `gh run rerun <run-id>` to retry the same run. Capture the workflow run ID, conclusion, head SHA, and attempt number.

Evidence:

- fork pull-request URL;
- branch-protection setting snapshot;
- workflow payload and trusted run metadata;
- check conclusion for `neutral`;
- check conclusion for `failure`;
- retry run metadata;
- records showing the required status stayed blocked.

The pass criterion is that GitHub treats `neutral` as satisfying the required check so the pull request is mergeable, while `failure` leaves it merge-blocked. Tenet's verify-level conclusion for an unavailable or failed required control is `failure`, never `neutral` (ci §10).

## CP-0046 real-sandbox paths

Run the private Ed25519 paths in `vedprakash-m/tenet-sandbox`. Run the public-sandbox Sigstore observation before changing ci §3; use the named `tenet-sigstore-probe.yml` workflow and `sigstore-probe.mjs` procedure in `tenet/specs/plan/0.3.1.md`.

Open or update a protected pull request and exercise these paths:

1. Normal pass: the sealed test job runs with no write token and no network or shared cache with the attest job; the attest job signs the receipt and writes it to the evidence ref.
2. Signed candidate: create a fixed candidate by head SHA and prove the candidate cannot be reused after the SHA changes.
3. Tampered report: change the test bundle after the sealed job writes it; the verify result must be `failure`, not a success or neutral result.
4. Wrong run: present a bundle from another workflow run; it must return `TN-RECORD-BUNDLE`.
5. Retry: retry the workflow; the run ID and attempt must remain distinct while the relevant result stays idempotent.
6. Partial shards: withhold or corrupt one matrix bundle; no partial result may become complete.
7. Fork: rerun a fork pull request and prove the writer path resolves the fork head and base without accepting the fork token as the protected identity.
8. Person presence: submit one ordinary key and one security-key presence path if the signing backend supports it. Ordinary keys record presence unavailable; a reused challenge must fail.
9. Missing key or signature: remove or invalidate the protected signing identity; the result must be `failure` with an unsigned or unavailable evidence state.

Evidence:

- sealed workflow and attest workflow run IDs;
- test bundle and attest metadata;
- candidate IDs and SHA bindings;
- tamper and wrong-run diagnostics;
- retry attempt and redelivery data;
- fork event payload;
- signature, key ID and evidence-store path;
- person-presence payload and challenge result.

Pass CP-0046 only when the real-sandbox normal pass, candidate, tamper, wrong-run, retry, partial-shard, fork, and missing-key paths match the contract and each `failure` remains observable.

## Final evidence check

Before closing CP-0019 or CP-0046, confirm the run directory contains:

- the complete replay run ID and run state;
- every workflow payload;
- trusted token evidence;
- every decision record;
- every check conclusion;
- every redelivery result;
- CP-0040 fork and required-status evidence;
- CP-0046 signed and failure evidence.

Do not merge, tag, publish or rewrite a packet as part of this run. Record the evidence, then decide each packet from the recorded result.
