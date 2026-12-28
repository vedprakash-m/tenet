# What works today

This page names shipped behavior, advisory behavior and work that is not built yet. It does not count an open pull request or a draft packet as released behavior.

Core and runner 0.4.8 are the current pair on npm; 0.4.7, 0.4.6, 0.4.5, 0.4.4, 0.4.3, 0.4.1 and 0.4.0 remain available.

The sections "New in 0.4.8", "New in 0.4.7" and "New in 0.4.6" name what those releases added.

## Shipped by release

| Capability | Today | Release |
|---|---|---|
| Install and remove Tenet | Built. `tenet init`, `upgrade`, `doctor` and `remove` manage the repository setup. | 0.1.0 |
| Specification inventory and drafting | Built. `tenet onboard` prepares an assignment; `bless` accepts sections by an explicit human choice. | 0.1.0 |
| Specification checks and fixes | Built. `tenet check`, `fix` and `split` report or repair specification structure and citations. | 0.1.0 |
| Specification context and MCP | Built. `tenet context` and the local MCP server read approved repository context. | 0.1.0 |
| Proof cards and local verification | Built. `tenet verify --local` creates a local preview; CI workflows collect evidence. | 0.1.0 |
| Board and full board views | Built. `tenet board` shows specifications and, in later releases, work and decision state. | 0.1.0 and 0.2.0 |
| Work events, leases and replay | Built. Tenet keeps work events and reduces work state. | 0.2.0 |
| Alpha.1 rule modes and policy levels | Built for the rules that ship in the package. `observe` records, `advise` reports what would block, and `enforce` blocks as the rule specifies. | 0.2.0 |
| Pull-request decisions | Built for recorded and replayed decisions. Live forge replay remains later-boundary work. | 0.2.0 |
| Signed evidence | Built for the private-key Ed25519 recorder path. Public Sigstore/OIDC fallbacks are not automatic. | 0.3.0 |
| Two-job sealed verification | Built. The test job and attest job keep test execution and signing separate. | 0.3.0 |
| Work commands | Built on the 0.4.0 tag. `next`, `assign`, `move`, `result`, `decide`, `escalate`, `resume`, `lease`, `release`, `record`, `inspect`, `resolve`, `close`, `new` and `task` manage or inspect work. | 0.4.0 |
| Quick-pull-request work refusal | Built. Commands for `pr-<n>` refuse local work mutations except the allowed read and replay operations. | 0.4.0 |
| Reference runner | In 0.4.8, the runner takes a careful change through shaping, the Owner's approval, tests, build and verify, and marks its pull request ready. Until the Owner approves, it leaves its pull request in draft. In 0.4.1 the runner could not finish shaping. In 0.4.3 to 0.4.6 it stopped after pinning the tests until someone ran `tenet move --to build` in the work's checkout. This was tried on packed packages with a stand-in forge, agent host and CI; the live real-sandbox proof is still pending. | 0.4.5 |
| Core and runner release pair | Core and runner 0.4.8 are published on npm. The tag and matching-pair metadata are present. | 0.4.8 |
| Quick-start journeys | PR [#190](https://github.com/vedprakash-m/tenet/pull/190) merged. The journeys and prompt are part of the repository. | 0.4.0 |
| Post-0.4.0 base recovery fixes | PR [#266](https://github.com/vedprakash-m/tenet/pull/266) named `--base` and origin-head recovery in the `tenet new` error; PR [#267](https://github.com/vedprakash-m/tenet/pull/267) named the same options in runner creation output; PR [#268](https://github.com/vedprakash-m/tenet/pull/268) told first-run init users to commit before onboarding. These fixes are not in 0.4.0. | Post-release fixes |
| Verified quick changes | Built. After merge and a passing default-branch test workflow, the recorder reports whether each acceptance item passed. The board counts verified changes and identifies unsigned results. | 0.4.1 |
| Records-only reconstruction | Built and merged. `tenet_reconstruct` reads only the local `refs/tenet/records` ref and never fetches. | Main |
| Repository health | Built in advisory mode. Coverage, cognitive complexity and architecture cycles report findings; none block today. | Main |
| Health diagnostic wording | Built. Proof-card and health reasons lead with plain words and put error codes in parentheses. | Main |
| Outside pilot protocol | E1-E12 are approved. A named project, dates, contact and publication boundary are still required. The pilot is not started. | Protocol approved; pilot not started |

## New in 0.4.8

- After each agent step the runner deletes new files that the project's own `.gitignore` covers, such as build output in `dist/`, instead of refusing the step.
- `tenet upgrade` names each file it left alone because you edited it, when the new version changes that file.

## New in 0.4.7

- Careful changes work in Python projects that use pytest, with `pip` or `uv`. This was tried with invented projects, a stand-in forge and a stand-in agent host; no live project has been tried.
- `tenet init` writes a Python check that installs pytest where the check looks for it.
- The runner continues from the pinned tests to the build by itself. Before, someone had to move the work by hand.

## New in 0.4.6

Works now:

- `tenet doctor --readiness` reports what each area still misses, and `tenet status --reviews` lists work waiting for a person. No area is reported ready without the required facts; a few runs never qualify. See [readiness](#readiness).
- Intake [request records](records.md#intake-request-records): `tenet intake` records admitted, linked, deferred, rejected and already-resolved requests separately from work, and `tenet new --request <id>` links new work to its request.
- Merge-queue test runs keep their own candidate-only proof and publish the check on the candidate; the merge safety report says when the default branch has moved. No live merge queue has been tried.
- A verifier agent card and its stop-and-escalate skill. The reference runner can start it after integration when a project copies the optional [post-merge workflow](post-merge-verifier.md); no standard loop starts it.
- `tenet build --target claude-code` writes the files Claude Code needs, with a guard for protected files. The guard covers file edits, not shell commands.
- `tenet import` creates unapproved work from Markdown files and folders, and from saved GitHub issue or pull-request lists.
- Findings from SARIF security-scan reports.
- Saving a record no longer slows down as history grows. In older versions, a save started from a subfolder could drop earlier records; that is fixed.
- `tenet board --durability` shows what lasted for 30 days, and says what it cannot see.
- An approval stops counting when its review is edited or dismissed; another review remains independent. With `approvals` set at `verify` or `assure`, the recorder evaluates the same change again after a dismissal. In 0.4.5 a dismissed review still counts.
- Visual attestations refuse missing files, files over 50 MiB, digest mismatches and more than 200 artifacts.
- At `verify` or `assure`, with an enforced `health-ratchet` and an approved starting commit, a missing merge record that reaches 24 hours holds new express and quick pull requests in affected areas opened after that boundary; careful and deep work cannot bypass it by relabelling.
- The [independent specification reader](../pkg/independent-reader/README.md) and its fixture comparison are available in a repository checkout. It reads cases without the SDK, network or a model; it is not in the npm package and does not gate `tenet check`. The comparison reports 90 agree and 1 partial across 91 fixtures; the partial case measures Git batching, not reader behavior.
- Check categories and advisory mutation reports: a `mutation` report needs a `dimension`, but survivors do not set a verdict or count as tests. See [owner controls](owner-controls.md#check-categories-and-mutation).

Also works, for projects that ask for it ([owner controls](owner-controls.md)); none of it has been tried on a live GitHub project:

- approvals by risk, the express lane, delegating a decision, and campaigns;
- signed decisions with a security key; [assure](owner-controls.md#assure) is available on non-alpha standards that support it, and is turned on from `verify` in a change of its own. No real security key or live GitHub project has been tried;
- automatic tightening of the health limits, off unless `health.auto_tighten` is `true`;
- continuing promises. A promise alone starts no check; the optional [post-merge workflow](post-merge-verifier.md) can start a verifier when qualifying evidence exists. A report alone does not change a promise;
- an attribution record for each merged change, and the `AGENTS.md` files that cover an agent step's paths.

An approval given after a check evaluates the change again in the cases [owner controls](owner-controls.md) lists; it also names the other events that can restart the check. This has not been tried on a live GitHub project.

In the code, but not connected to a command or loop:

- factory dispatch, triggers, scoring and comparison-suite execution; the optional routing itself is deterministic. Mutation reports are advisory; they do not start an automatic fix or set a gate verdict;
- fix hints for agents: `tenet verify --local --work` writes them; no automatic handoff is connected, but an explicit repair assignment can receive them as untrusted input.

## Readiness

`tenet doctor --readiness` reports each area on the protected target: `ready` when every required criterion is `met`, `declined` when a health decline is known, and not proven when a criterion is `missing` or `unknown`. It shows the mode, sample window and missing facts. It is a report only: it does not automatically defer or reject requests, change a lane, or alter approvals or merge decisions. Areas come from `areas` in `tenet.yaml`, or one per CODEOWNERS pattern if absent.

Set a whole-run limit per area, as an integer of at least `1`:

~~~yaml
readiness:
  areas:
    src:
      max_run_minutes: 15
~~~

Speed and stability need the latest five completed default-branch runs of the test workflow in the last seven UTC days, under the same policy and test workflow as the branch tip. All five must succeed and finish within `max_run_minutes`; at least two successful runs must have distinct run IDs. The whole run ends when its last job ends; retries are separate attempts. The list must belong to the current commit. Do not average or skip failed attempts. A shorter listed window counts only when it already proves the same facts. A failed or timed-out attempt makes stability `missing`; a gap, insufficient samples, an unconfigured limit, a stale identity or unavailable protected evidence stays `unknown`. Missing evidence is not a failure and does not prove readiness. This says nothing about the machine.

Readiness also needs a configured owner that resolves, pinned required checks and protected paths, and applicable health holding. A protection rule alone does not prove that its required paths are covered: the `protected-surfaces` rule must be enforced, and `tenet.yaml`, `tenet.lock`, the test workflow file and something for each `protect` entry must be on the default branch. Health uses the protected area result and applicable readiness holds; if either cannot be evaluated, health is `unknown`.

`tenet doctor --readiness` fetches nothing. First run `git fetch origin`, `git remote set-head origin --auto` and `git fetch --no-tags origin refs/tenet/evidence:refs/tenet/evidence`. Put the public key that matches the recorder's signing key in `TENET_SIGNING_KEY`, as PEM text; never use the private key on your computer. Without the evidence or a matching key, readiness stays unknown.

## Records

The publication workflow from PR [#224](https://github.com/vedprakash-m/tenet/pull/224) is merged. The remote records ref exists; it does not prove that every merged change has a verified outcome.

After publication, `tenet board --fetch` will read the records ref. MCP can also read the local ref. `tenet_reconstruct` is already merged and reads a pull-request work result from the local records ref only.

See [Records](records.md).

## Health indicators

The core health evaluator is built. It can compare committed baselines, reports and changed lines. This does not mean every indicator is enforced.

PR [#236](https://github.com/vedprakash-m/tenet/pull/236) merged the repository baseline and advisory health configuration. Coverage, complexity and architecture report findings, but none enforce or block.

Left out of 0.4.x:

- trusting other tools' health reports (CP-0064). A tool cannot prove which files it read, so the Owner left it out on 2026-12-24. It may be reopened for one named tool a project needs.

Not built:

- merge-time health atomicity (Tenet reports merge safety on the proof card, but does not itself stop or make a merge);
- protected supervision of checks from other tools (since 0.4.4 it covers only Tenet's own checker);
- enforced health policy for this repository.

See [Health indicators](health.md).

## Evidence and release state

Advisory means Tenet reports or records the result without making it the reason a pull request stops. Enforced means the pinned rule can block when all required inputs apply.

In 0.4.8, the careful lane runs from shaping to a ready pull request with a stand-in forge, agent host and CI. The live sandbox proof remains pending; Tenet must not describe it as observed or passed until it exists.
