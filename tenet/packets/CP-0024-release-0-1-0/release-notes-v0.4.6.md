# Tenet 0.4.6

## What you gain

- **You decide how much review risk needs.** List `approvals` in `tenet.yaml` and, at `verify` or `assure`, a change waits for the human decisions its lane calls for.
- **Small changes can take an express lane**, within limits you set.
- **You can hand a decision to another owner** until a date, and take it back.
- **Campaigns:** approve one intent over several targets once; each child change is still verified by itself, and repeated failures halt the campaign.
- **Signed decisions with a security key** (`tenet sign`).
- **A stricter level, `assure`,** for projects that need it: hidden tests kept outside the repository, two signed approvals of the vision on different dates, and nobody approves their own change. [How to turn it on](../../../docs/owner-controls.md#assure).
- **Requests get their own record** (`tenet intake`): admitted, linked, deferred, rejected or already resolved, also when no work starts. `tenet new --request <id>` links new work to its request.
- **"Ready" areas:** `tenet doctor --readiness` can show that an area is ready, from signed test runs and code health. It only reports.
- **Merge queues:** results from a GitHub merge queue are now read, with their own proof, and the merge safety report works there.
- **Promises that keep being checked:** what a change promised to preserve can later be reported as broken. A project can opt into a post-merge verifier workflow that starts when qualifying evidence exists; its report alone does not change a promise.
- **Health limits can tighten themselves**, if you turn it on.
- **A record of who did what** for each merged change, by kind only, with no names.
- **Also:** `tenet import`, an optional Claude Code binding, readiness and review reports, better SARIF handling, fix hints for agents, and stricter handling of withdrawn reviews and visual evidence.
- **[Independent specification reader](../../../pkg/independent-reader/README.md):** available in the repository, without the SDK, network or a model; its fixture comparison reports 90 agree and 1 partial across 91 cases. The partial case measures Git batching, not reader behavior. It is not in the npm package and does not gate `tenet check`.
- **Check categories and advisory mutation reports:** a `mutation` report needs a `dimension`. Missing or malformed reports and survivors do not set a verdict or enter test totals.

Details and examples: [owner controls](../../../docs/owner-controls.md).

- **Saving a record no longer slows down as history grows.**
- **Fixed: replies now count.** In 0.4.0 to 0.4.5, Tenet refused every captured `/tenet` reply and review ("expected a pull request or push workflow run"), so an approval given as a reply was never recorded. If you approved that way, reply again after the upgrade.
- **Fixed: Tenet can now post its questions.** The standard recorder workflow lacked permission to comment (`pull-requests: write`), so a decision request could not appear on the pull request. `tenet upgrade` changes it; if you edited `.github/workflows/tenet.yml`, change `pull-requests: read` to `write` yourself.
- **An approval can turn the check green by itself:** the same change is evaluated again after the approvals [owner controls](../../../docs/owner-controls.md) lists.
- **The GitHub check conclusion controls merge under branch protection:** a failed check can still say `advisory`; an unblessed intent does not by itself cancel explicit approvals at `verify`. A dismissal also restarts the check when `approvals` is set at `verify` or `assure`.
- **Fixed:** in older versions, a save started from a subfolder of your repository could drop earlier records.

## What you must do

1. Install 0.4.6, run `tenet upgrade` in the repository and merge that before adding any new `tenet.yaml` key. If you use the runner, install the same version of it.
2. Turn on only what you want. `approvals`, `express` and `health.auto_tighten` change nothing until added.
3. Before adding `approvals`, check that enough people other than the pull-request author can approve. Careful changes need one, deep changes two.
4. To turn automatic health limits off again, set `false`; do not delete the key.
5. After a reply that does not restart the check, such as a delegation, push again or re-run the check.
6. If a root `factory.yaml` of another tool exists, expect it to be treated as protected.
7. To start a verifier after integration, copy the [post-merge workflow](../../../docs/post-merge-verifier.md) yourself. Tenet does not install it; no standard loop starts it.

## Known limits

- None of the above has been tried on a live GitHub project: not `assure` or signing with a security key, requests, "ready" areas, the verifier start, merge queues, automatic limits, promises, imports, or the Claude Code files. Tests used stand-in forges and test keys.
- No real security key has been tried. The hidden-test App for `assure` must report on the exact commit Tenet tested, which for a pull request is GitHub's temporary merge commit; a ready-made App may not. That the builder cannot see the hidden tests is your declaration, not something Tenet proves.
- At `assure`, who wrote a change is checked again whenever an approval of that change is used. Approvals of the vision are checked when they are given, and commands on your own computer rely on what the recorder kept.
- A continuing promise alone starts no check; the opt-in workflow can start a verifier when qualifying evidence exists. A report alone does not change a promise.
- A reply that is lost or deleted does not restart the check, an edited reply never counts as an approval, and two answers at the same moment can still need a re-run.
- The merge safety recorder accepts live merge-queue runs; a live GitHub proof remains pending.
- Factory dispatch, triggers and scoring are not connected. Mutation reports do not start automatic fixes or set a gate verdict. An area with fewer than five test runs in the last seven days is never shown as ready.
- A request record follows the repository address: after a rename, Tenet warns about the earlier record but does not join the two.
- Trusting other tools' health reports (CP-0064) is left out of 0.4.x.
- The live real-sandbox careful-lane proof remains pending.
