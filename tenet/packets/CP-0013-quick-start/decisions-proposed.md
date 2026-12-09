# CP-0013 proposed decisions

These answer the eight rows in [preflight.md](preflight.md). Each item gives the rule I recommend, where its text would go, an alternative, and why I recommend it. The Owner approves or changes them item by item. Nothing here takes effect until the Owner approves it.

Drafted by the independent reviewer (Sonnet). The reviewer will later review CP-0013's build against the text the Owner approves, not against this draft.

Changes to UX text and to the plan are L2 and need the Owner's approval. Changes to PRD requirements are L1 changes and need the Owner as document owner (R-209). No item touches a protected section.

## How to approve

Answer each item with *approve*, *approve with change: …*, *take the alternative*, or *defer*. Please settle F2 and F3 first: F2 needs an Owner action, and F3 decides what "quick start passes" means in the plan §1 gate.

| Item | Topic | Recommendation | Touches |
|---|---|---|---|
| F1 | Version in commands | Every documented command names the npm version; one source of the version, which `check:examples` checks | UX Part 0, README, docs |
| F2 | Template repository | The Owner creates `vedprakash-m/tenet-starter`; CP-0013 owns its payload in `examples/starter/`; CP-0024 pushes and tags | UX Part 0 (unchanged), onboarding §4 step 7 (unchanged) |
| F3 | What CI can prove | Automated three-platform CI for the deterministic steps; observed runs for agent drafting and the careful change | plan 0.1.0 CP-0013, plan §1 gate wording |
| F4 | Candidate lock | Before publication, prove at `protect` with the candidate lock; after publication, CP-0024 re-runs at `verify` | plan 0.1.0 CP-0013 and CP-0024 |
| F5 | `--runner` input | `--runner <tgz>` is optional and required only for the careful-change step | plan 0.1.0 CP-0013 Exports |
| F6 | Docs location | `docs/quick-start/` replaces `docs/getting-started.md`, which keeps one pointer line | plan 0.1.0 CP-0013 Owns |
| F7 | Edge-case outcomes | Expected outcome per fixture, below | plan 0.1.0 CP-0013 Fixtures |
| F8 | Qualifying hosts | A host qualifies when CP-0055's adapter proving passed on it; named only in non-normative docs | plan 0.1.0 CP-0013 Proving |

## F1. Version in commands

**Rule.** Every install or run command in the README, `docs/` and UX Part 0 names an exact npm version, never a range or none. The version appears as written text, not a placeholder, so users can copy it. `npm run check:examples` fails if any documented `@vedprakash-m/tenet` install or `npx` command has no version, or names one other than `package.json`'s. At release, CP-0024 updates the version in each place in the same commit as the version bump.

**Why.** R-221 already says "always name a version". The README and getting-started page break it today, and UX Part 0 names a version (`0.1.0-alpha.0`) that npm never had. A check stops this drifting again.

**Alternative.** Keep unversioned commands in the README for "latest" and name versions only in UX. That needs an L1 change to R-221 and makes the README depend on the npm tag (G1).

**Depends on.** G1 (which npm version 0.1.0 is; #154 proposes 0.4.0).

## F2. Template repository

**Rule.** The Owner creates the public template repository `vedprakash-m/tenet-starter` (an account action only the Owner can take). CP-0013 owns its contents in `examples/starter/` and adds a check that the payload installs and passes `tenet check`. CP-0024 copies the payload to the template repository and tags it at release (onboarding §4 step 7, unchanged).

**Why.** UX Part 0, UX 1B and onboarding §4 already promise the template, and R-221 says "a template repository starts new projects". Keeping the payload here lets the same CI test it as the package.

**Alternative.** Drop the template from 0.1.0: UX 1B starts with `tenet init` in an empty repository, and the template moves to 0.1.x. That means L2 changes to UX Part 0 and 1B and onboarding §4, plus an L1 change to R-221.

## F3. What CI can prove

**Rule.** Split the proving into two parts. The plan §1 gate's "Quick start passes on three platforms" means part A.
- **A. Automated, on Windows, macOS and Linux**, from the packed candidate in temporary repositories:
  - 1A: `init`, then `onboard --inventory-only`.
  - Fixed fixture drafts stand in for the agent's output, followed by `bless`.
  - A quick change through `check` and `verify --run-checks --local`.
  - A governed spec change.
  - `board`.
  - 1B: the same steps from the starter payload.
- **B. Observed** and recorded in `tenet/packets/CP-0013-quick-start/evidence/`:
  - the shipped prompt, run with qualifying hosts (F8), drafting real specifications;
  - one careful change taken by the runner in the public sandbox (L-0056 D4), stopping for the approval.

  B may stay "pending real-sandbox observation" when that is said honestly.

**Why.** The CLI never calls a model, and a careful change needs a human approval from a second identity. Neither exists in CI. Without this split, the proving can never pass.

**Alternative.** Treat the whole journey as an observed manual run, with no CI. That is cheaper to build, but it loses the three-platform regression check on every pull request.

## F4. Candidate lock

**Rule.** Before publication, part A runs at `protect` with the candidate's `x-integrity-source: "local"` lock. It expects the card to say "advisory: local lock" and expects no `verify` claim. After publication, CP-0024 re-runs part A against the registry package at `verify` before moving the npm tag (G1).

**Why.** CI §3 already refuses local locks at `verify`. This keeps that rule and still proves `verify` on the real published bytes before users are pointed at them.

**Alternative.** A test-only flag that trusts a candidate digest at `verify`. I advise against it: it adds a bypass to a trust rule.

## F5. `--runner` input

**Rule.** `prove:quick-start -- --candidate <tenet-tgz> [--runner <runner-tgz>]`. Without `--runner`, it runs part A only. With `--runner`, it also installs both tarballs together and runs the runner's dry steps, up to where it would open a pull request. The careful change itself stays in part B.

**Why.** It matches the command in CP-0024's proving and keeps CP-0013 usable before the runner is packable.

## F6. Docs location

**Rule.** `docs/quick-start/` (index plus one page per journey) replaces `docs/getting-started.md`. The old page keeps one line pointing to the new one, so existing links work. Docs explain and never add rules.

**Alternative.** Keep `docs/getting-started.md` as the only page and drop `docs/quick-start/` from Owns.

## F7. Edge-case outcomes

| Fixture | Situation | Expected |
|---|---|---|
| `without-settings` | The user cannot change repository settings (no branch protection or required checks) | Setup completes at `observe`. The card and `doctor` name the missing setting and say nothing blocks merges. Exit 0 |
| `failed-global-install` (edge case) | `npm install --global` fails on permissions | The prompt's `npx -y @vedprakash-m/tenet@<version>` path completes the same journey (UX Part 0) |
| `existing-ci` | The repository already has a test workflow | `ci_mode: "existing-ci"`. `init` adds the Tenet step to that workflow, and does not add `tenet-tests.yml` (onboarding §2) |
| `existing`, `new` | The two UX journeys | The cards from UX 1A and 1B, at the levels in F4 |
| version mismatch (edge case) | The installed CLI differs from `tenet.lock` | `doctor` names both versions and the upgrade command. Exit as the existing lock-mismatch code (`TN-LOCK-MISMATCH`, warning, exit 0) |

## F8. Qualifying hosts

**Rule.** A host qualifies for the observed prompt run when CP-0055's adapter proving passed on that host and version (CP-0055 E6). The observed run uses two qualifying hosts, or one plus the `command` adapter, as the plan §1 gate does. Host names appear only in non-normative docs and evidence, never as a requirement (R-003). Behavior's "identify required host, forge and executables" becomes a printed list from `doctor`: Git, Node 22 or later, a GitHub remote for CI cards, and `gh` only for the runner.
