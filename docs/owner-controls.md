# Owner controls

> Added in 0.4.6. Existing controls were tested with stand-in forges and test keys. No live GitHub project or real security key is claimed for the new paths below.

Most of these stay off until your `tenet.yaml` asks for them. An older version rejects a `tenet.yaml` with a new key, so upgrade and merge the upgrade first.

Replies are comments on the pull request. An edited comment is not read as an approval. With both Tenet workflows installed, Tenet evaluates the same change again, from its latest test results, after an accepted definition, policy or campaign approval or a health waiver. With `approvals` set, at `verify` or `assure`, it also does so after an owner's review, or its dismissal; an edited reply can restart it, but does not count as an approval. After any other reply, such as a delegation, push again or re-run the check. If answers keep changing meanwhile, the check says "not settled, run the check again".

Every owner who approves, delegates, receives a delegation or answers a campaign needs a GitHub account in `tenet.yaml`, merged on the default branch first. Without it their answers count for nothing:

```yaml
owners:
  - id: alex
    name: Alex
    forge_accounts: [alex-login]
```

## Approvals by risk

Add `approvals` to `tenet.yaml`, for example `approvals: {careful: 1, deep: 2}`. From level `verify`, a change then needs that many human decisions before the check passes. Without the key nothing is asked.

- An approved definition counts for its packet. An owner's approving review of the latest commit counts for every changed packet. A change without a packet counts as quick.
- One person counts once, however many accounts they use. Owners who share an account count as one, as do a delegate and the owner who gave the right.
- The author of the pull request, a bot and a withdrawn review never count. What cannot be read counts as missing.

A solo maintainer who opens their own pull requests cannot meet this: you need a second owner, or a separate bot account that opens the pull requests.

The GitHub check conclusion controls merge when `Tenet` is a required check in repository branch protection. Tenet does not stop a merge itself. GitHub Free has no branch protection for private repositories, so there a failed check only informs, and anyone who can merge still can. The proof-card badge is not the check conclusion: a failed check can still say `advisory · intent not yet blessed`, and that badge does not by itself cancel explicit approvals at `verify`. Other failing rules can still stop the change.

## Express lane

```yaml
express:
  max_files: 2
  max_lines: 40
  per_area_daily: 3
```

There are no defaults: without the key there is no express lane. The recorder grants it to an open pull request inside the limits, with a passing test run and checks and no protected, specification or weakened-test change. Tenet's own files, `.github/`, configuration and data files and any path containing "flag" are always refused; a flag inside an ordinary source file is not detected. A grant ends at `checked`: it does not change the check's result and does not authorize the merge. Below `verify` it is advisory.

## Delegate a decision

```text
/tenet delegate approve-definition <owner-id> 2027-01-31T12:00:00Z pr-7
/tenet revoke <grant-id or comment-id>
```

Use an owner ID from `tenet.yaml`, not a login. The last word is one work ID or `*`. The expiry is UTC. A grant stops counting when `tenet.yaml` changes on the target branch. Neither owner may be a bot, the author or a committer of the change it is used on. `delegate`, `change-policy`, `widen-permission`, `amend-vision` and `campaign-approval` cannot be delegated, and a delegate cannot delegate further. A delegated stop or revise counts even when authorship is unknown.

## Campaigns

Put `campaign.yaml` beside the campaign's `packet.yaml`:

```yaml
targets: [service-a, service-b]
scope: ["src/**"]
excluded: []
stop: {failed: 2}
```

To leave a target out, name it with a reason, and keep it in `targets`: `excluded: [{target: service-b, reason: "Migrated by hand"}]`.

Create a child with `tenet new --title "..." --type feature --work-type feature --parent <campaign-id>`. With more than one target, the child's `packet.yaml` names its own in `campaign_target`. From `verify`, the recorder asks an owner to approve the campaign; `/tenet approve @<evaluation>` or `/tenet pick 3 @<evaluation>` approves (`1` stops, `2` asks for revision). The approval covers a child whose target is included and whose changed paths stay inside `scope`, while `tenet.yaml`, the targets and the scope keep their content. The approver may not have written the child, and protected changes are never covered. Every child is still verified by itself.

A campaign halts when `stop.failed` targets have failed: a child was cancelled or blocked and none was checked or integrated. A halted campaign refuses new children and covers none. `tenet board` shows it.

## Signed decisions with a security key

Register the public key under the owner in `tenet.yaml`:

```yaml
owners:
  - id: alex
    name: Alex
    forge_accounts: [alex-login]
    keys:
      - public_key: "sk-ssh-ed25519@openssh.com AAAA..."
        added: "2026-12-24"
```

Only `sk-ssh-ed25519@openssh.com` and `sk-ecdsa-sha2-nistp256@openssh.com` keys are accepted. Then:

```sh
git fetch --no-tags origin refs/tenet/records:refs/tenet/records
git ls-tree -r --name-only refs/tenet/records -- decisions/requests/
tenet sign <request> --actor alex --choice <id>
```

The file name without `.json` is the request ID (`sha256:` and 64 hex digits). Read one with `git show refs/tenet/records:decisions/requests/<request>.json` to find the one you mean. Post `/tenet sign @<evaluation>` followed by the signature the command prints. **No real security key has been tried.** See [assure](#assure) for its additional decision requirements.

## Assure

`assure` is selectable on a supported non-alpha standard. Projects that do not select it keep their existing behavior. On such a standard, an incomplete request is refused and names the missing prerequisite; there is no fallback to a lower level. Alpha and `0.0` standards keep `observe` behavior and warn that `assure` is unavailable. The setup has not been tried on a live GitHub project.

1. Start at `verify`. Upgrade and merge the upgrade first; an older version rejects new policy keys.
2. Open the first pull request at `verify`. Merge the holdout settings, the registered security key and the `approvals` policy there; do not change the level in that pull request:

   ~~~yaml
   level: verify
   approvals: {careful: 1, deep: 2}
   holdout:
     mode: external
     check: hidden-cases
     app: 4242 # example only; replace with your numeric GitHub App ID
   ~~~

3. Register the owner's public security key as shown above, pin the external check and configure its positive integer GitHub App ID. The forge's Actions app ID `15368` is never allowed. The protected policy must declare that the builder cannot read the check's source or cases; isolation is `declared`, not proven. An in-repository check or an `external` declaration alone is insufficient.
4. Open a second pull request that changes only `level` in `tenet.yaml`, from `verify` to `assure`. Use a reviewed `change-policy` decision to activate it; the activation decision itself requires `person-present`. Validate the proposed policy and prerequisites before approving it. If the base moves before that pull request merges, the decision is asked again.
5. Ratify the exact current vision bytes twice with valid `person-present` `amend-vision` approvals, on distinct requests and different UTC dates. The forge's server-set creation time determines the date; the same eligible owner may give both. A changed vision digest restarts the count.

The App must report on the exact commit Tenet tested. For a pull request checked as GitHub's temporary merge commit, that is `refs/pull/<n>/merge`'s SHA, not the pull request's latest head SHA. An App that reports only on the latest head never counts; most ready-made Apps will not fit. The App must be able to publish a check for the tested SHA, for example:

~~~text
POST /repos/ORG/REPO/check-runs
{"name":"hidden-cases","head_sha":"<tested_commit>","status":"completed","conclusion":"success","completed_at":"2026-12-24T21:00:00Z"}
~~~

The recorder queries that check on the exact tested commit and keeps a signed observation that binds it to the target policy and tested revision, with successful completion, `isolation: "declared"`, a positive integer check run ID and the ID of the App that made it. It must match `holdout.app`; missing, stale or unverifiable evidence fails the evaluation. Tenet does not read the external cases or add a network path to them.

If the App finishes late, someone with write access to the repository can re-run all jobs in the **Tenet recorder workflow** that posted the check, not the test workflow: `gh run rerun <tenet-workflow-run-id>`. The recorder reuses the original bundle, reads the App's result again for the same tested commit, and keeps it beside the first proof. The standard setup keeps bundles for seven days; after that, run the tests again. If the pull request or queue candidate has moved, test the current revision instead.

For every approval or waiver, including native reviews, plain replies and signed answers, resolve the owner and all configured forge accounts. None may be the pull-request author, a committer of the tested change or a listed bot. Unknown authorship or eligibility is no approval; a plain reply at `assure` does not count when committers or bot accounts are unknown. Retain separation evidence at decision time; standing approvals need current eligibility for new work.

A late, out-of-order or repeated delivery does not change the forge's creation date for ratification.

A solo owner may ratify twice on different UTC dates and approve eligible work opened and committed by someone else or a separate bot identity. They cannot approve or waive their own authored or committed change, use their bot as an approver, or satisfy a separately configured two-person count alone. Arrange an independent eligible approver or choose a lower level; an evaluation never silently downgrades.

## Automatic health limits

With [health indicators](health.md) configured, adding `auto_tighten: true` under `health` lets a recorded run on the default branch, at `verify` or above, tighten a health limit when the evidence is complete. The recorder then judges a change against the stricter of your reviewed limit and the automatic one. `tenet verify --local` shows only the reviewed one and says so. To switch it off set `false`; **do not delete the key** after using it, because a limit left behind still counts in the merge-safety check. A reviewed baseline entry with a higher `reset_seq` replaces an automatic limit.

## Continuing promises

A packet can declare what must stay true, with the cases that prove it. See [records](records.md#who-did-what). A promise alone starts no check. The optional [post-merge workflow](post-merge-verifier.md) can start a verifier when qualifying evidence exists; its report alone does not change a promise. A failure counts only after somebody has the verifier report it and that report is merged.

## Check categories and mutation

A check can name a `dimension`: `functional`, `compatibility`, `non-functional`, `health`, `safety-security`, `outcome` or a project-specific `x-<name>`. To opt into advisory mutation evidence, set `report: mutation` and give the check a dimension. `method` defaults to `mutation`; naming a different method or adding `matrix` is refused.

~~~yaml
checks:
  mutation:
    run: npm run mutation
    report: mutation
    dimension: functional
    report_from: file
    report_path: mutation-report.json
~~~

`report_from: stdout` is also supported. The bundle keeps the raw report bytes and digest; the recorder reads those bytes again. Missing or malformed reports are advisory diagnostics, not a failed gate. Survivors do not set a verdict; mutation does not satisfy a lane claim or enter test totals. It does not start a fix or set a changed-line threshold.

An admitted report without a threshold is `unknown`; pending or contradictory counts are `inconclusive`. `catching_tests` counts distinct test IDs across killed mutants, not kills, mutants or all tests. It is omitted if any killed mutant lacks attribution or any mutant is pending; a complete empty report has zero. `eligible` and `equivalent` remain unknown when unavailable; other absent counts are omitted, not set to zero.

## Also recorded now

Each merged change gets an [attribution record](records.md#who-did-what), and each agent assignment lists the `AGENTS.md` files that cover its paths.
