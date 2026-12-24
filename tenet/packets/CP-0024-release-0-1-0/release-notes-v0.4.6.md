# Tenet 0.4.6

## What you gain

- **You decide how much review risk needs.** List `approvals` in `tenet.yaml` and, from `verify`, a change waits for the human decisions its lane calls for.
- **Small changes can take an express lane**, within limits you set.
- **You can hand a decision to another owner** until a date, and take it back.
- **Campaigns:** approve one intent over several targets once; each child change is still verified by itself, and repeated failures halt the campaign.
- **Signed decisions with a security key** (`tenet sign`).
- **Promises that keep being checked:** what a change promised to preserve can later be reported as broken.
- **Health limits can tighten themselves**, if you turn it on.
- **A record of who did what** for each merged change, by kind only, with no names.
- **Also:** `tenet import`, an optional Claude Code binding, readiness and review reports, better SARIF handling, fix hints for agents, and stricter handling of withdrawn reviews and visual evidence.

Details and examples: [owner controls](../../../docs/owner-controls.md).

- **Saving a record no longer slows down as history grows.**
- **Fixed: replies now count.** In 0.4.0 to 0.4.5, Tenet refused every captured `/tenet` reply and review ("expected a pull request or push workflow run"), so an approval given as a reply was never recorded. If you approved that way, reply again after the upgrade.
- **An approval can turn the check green by itself:** the same change is evaluated again after the approvals [owner controls](../../../docs/owner-controls.md) lists.
- **Fixed:** in older versions, a save started from a subfolder of your repository could drop earlier records.

## What you must do

1. Install 0.4.6, run `tenet upgrade` in the repository and merge that before adding any new `tenet.yaml` key. If you use the runner, install the same version of it.
2. Turn on only what you want. `approvals`, `express` and `health.auto_tighten` change nothing until added.
3. Before adding `approvals`, check that enough people other than the pull-request author can approve. Careful changes need one, deep changes two.
4. To turn automatic health limits off again, set `false`; do not delete the key.
5. After a reply that does not restart the check, such as a delegation, push again or re-run the check.
6. If a root `factory.yaml` of another tool exists, expect it to be treated as protected.

## Known limits

- None of the above has been tried on a live GitHub project; tests used stand-in forges and test keys.
- No real security key has been tried. `assure` is still not available.
- Nothing starts the check of a continuing promise by itself.
- A reply that is lost or deleted does not restart the check, an edited reply never counts as an approval, and two answers at the same moment can still need a re-run.
- The recorder does not support live merge-queue runs; the merge safety report does not run there. Run the tests on the pull request or push to the default branch.
- Factory dispatch, triggers and scoring are not connected. No check uses the mutation reader. No area can be reported ready yet.
- The independent specification reader is not in the package and is unfinished.
- Trusting other tools' health reports (CP-0064) is left out of 0.4.x.
- The live real-sandbox careful-lane proof remains pending.
