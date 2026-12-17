# Frequently asked questions

## Do I need a Tenet account or server?

Tenet runs as a command, CI workflow and files in your repository. Pull-request cards use the GitHub Actions workflows set up by `tenet init`.

## Does Tenet draft my specifications?

Tenet prepares an inventory and instructions. Your coding agent drafts the specifications and asks you about unresolved intent.

## Can I see what Tenet reads before drafting?

Yes. Use `tenet onboard --inventory-only` to prepare the inventory before sending source material to your agent through the drafting workflow.

## Can I try cards before blessing a specification?

Yes. Merge setup and skip drafting for now. The card reports that intent has yet to be blessed. Run `tenet onboard` when you want to begin.

## Does merging the setup pull request bless the draft?

Blessing needs an explicit human choice. Use `tenet bless` in your terminal. You can leave individual sections for later.

## What happens when someone edits a blessed specification?

The edit becomes a proposal. The last blessed text stays in force until a replacement is blessed. The board shows the edit or changed source.

## Does a passing test settle whether the change is right?

A pass tells you which tagged tests ran successfully on the named commit. Use the item text and results to decide whether the tests cover the intended change.

## Why does the card say “coverage not confirmed”?

Tagged results passed, but Tenet could not match them to every tagged test for the item. Read the result details to see what is available.

## How do `tenet level` and `tenet rules` work?

An adoption level describes the setup. Rule modes describe what a finding does: `observe` records it, `advise` reports what would have blocked, and `enforce` blocks the applicable rule. Use `tenet level` to set the project level and `tenet rules` to inspect or change one rule mode. A stricter rule mode needs the approved `change-policy` decision required by the 0.2.0 contract. For 0.3.0, moving to `verify` can require that decision before the level is changed.

## What does `tenet board` show?

The board shows specification sections waiting for blessing, changed sources and specification debt. In 0.2.0 and later it can also include work, decisions, reviews, runs and friction. `--since <rev>` filters changed board data, `--fetch` reads allowed external refs and `--open` writes and opens a generated view.

## How are pull-request decisions captured?

Tenet presents an immutable decision request and records a native approval or a reply bound to the pinned evaluation. The 0.2.0 implementation is proven against recorded events and independent decision cases. Live forge replay is parked; it is not planned for a release and will return only if users need it.

## Will Tenet block a pull request?

Setup starts at `observe`, where Tenet records findings. In 0.2.0 and later you can set an adoption level and choose `advise` or `enforce` for each rule. `advise` reports what would have blocked; `enforce` blocks the applicable rule. At `verify` or `assure`, unavailable signing or evidence can produce a failing check. Promoting a rule to a stricter mode requires an approved `change-policy` decision. Repository branch protection separately decides whether a result blocks merge.

## Where can I see which sections are waiting for me?

Run `tenet board`. It lists sections awaiting blessing, edited sections, changed sources and specification debt. In 0.2.0 it also adds work, decision, review and friction data; `--since` filters the view, `--fetch` reads allowed external refs and `--open` opens the generated board.

## What if the package and the lock disagree?

Run `tenet upgrade` after installing the intended package version. Review the regenerated setup before committing the changes.

## How do I remove Tenet?

Run `tenet remove` to remove managed setup and generated files. Your specifications and records stay. Tenet also keeps `.tenet/onboard/interview.json` because it contains the Owner's answers, and reports it as kept. Read the output for every removed path, every kept item and the reminder about branch rules.

## Which steps use the network?

npm needs the registry to install uncached packages. An installed Tenet normally checks the registry for package integrity during `init` and `upgrade`. If your network blocks that lookup or you get `TN-ENV-REGISTRY`, rerun with `--offline`. That records local integrity. When the registry is reachable, run an online `tenet upgrade` to pin the package for GitHub Actions.

Inventory, blessing, the board and command-line context work locally. Your coding agent may use its own model provider, and pull-request proof cards use GitHub.

## Sources

- [UX specification](../tenet/specs/ux-spec.md)
- [PRD](../tenet/specs/prd.md)
- [Onboarding specification](../tenet/specs/tech-spec/onboarding.md)
- [CI specification](../tenet/specs/tech-spec/ci.md)
