# Owner controls

> Added in 0.4.6. Everything here was tested with stand-in forges and test keys. None of it has been tried on a live GitHub project.

Most of these stay off until your `tenet.yaml` asks for them. An older version rejects a `tenet.yaml` with a new key, so upgrade and merge the upgrade first.

Replies are comments on the pull request. An edited comment is not read as an approval. With both Tenet workflows installed, Tenet evaluates the same change again, from its latest test results, after an accepted definition, policy or campaign approval or a health waiver. With `approvals` set, at `verify`, it also does so after an owner's review, or its dismissal; an edited reply can restart it, but does not count as an approval. After any other reply, such as a delegation, push again or re-run the check. If answers keep changing meanwhile, the check says "not settled, run the check again".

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

The GitHub check conclusion controls merge when `Tenet` is a required check in repository branch protection. Tenet does not stop a merge itself. The proof-card badge is not the check conclusion: a failed check can still say `advisory · intent not yet blessed`, and that badge does not by itself cancel explicit approvals at `verify`. Other failing rules can still stop the change.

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

The file name without `.json` is the request ID (`sha256:` and 64 hex digits). Read one with `git show refs/tenet/records:decisions/requests/<request>.json` to find the one you mean. Post `/tenet sign @<evaluation>` followed by the signature the command prints. **No real security key has been tried.** `assure`, the level that would require these signatures, is still not available.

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
