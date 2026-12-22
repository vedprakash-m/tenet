# External pilot maintainer guide

For what the pilot is and who can join, see [Join the outside pilot](../pilot.md).

Use this guide only after the pilot Owner has named the project, pinned the Tenet
candidate and agreed the publication boundary. This is a runbook for one pilot,
not permission to send project data to Tenet.

Keep normal repository policy in force. Tenet starts in an observing mode; do
not relax review, branch protection, signing or security requirements for the
pilot.

## 1. Record the pilot

Before installation, put these values in the pilot's private project record:

| Field | Record |
|---|---|
| Project | A private project identifier or agreed pseudonym |
| Owner | Person accountable for the pilot and publication decision |
| Contact | Person who collects the daily records |
| Window | First setup date and intended date of verified change 10 |
| Follow-up | Person and date for the day-30 check |
| Candidate | Exact npm version or tarball name, commit and package integrity |
| Categories | Service, library, multi-owner or data/infrastructure, as applicable |
| Agent identity | Agent definition, model, harness, toolset and task class |
| Comparison | Frozen paired tasks and reconstruction cases |
| Publication | Exact fields that may leave the project |

The coordinator supplies the candidate identity. Do not silently substitute a
newer version during the pilot. If an upgrade is required, record a new
candidate epoch and keep results from the two epochs separate.

The [approved CP-0023 Shape memo](../../tenet/packets/CP-0023-external-pilot/definition.md)
requires CP-0016 and CP-0024 before recruitment. This project contributes one
project to V-H1's three-project denominator, not all three. Freeze the
comparison protocol before outcomes: at least two comparable real tasks in each
condition per agent/task-class cell, and at least 12 reconstruction attempts
with equal sufficient-evidence and unresolved cases. Use the same agent
definition, model, harness, toolset and task class; historical comparisons
without matching identities are observational only.

## 2. Install and establish setup

Use Node.js 22 or later and Git 2.40 or later. Confirm the agreed candidate:

~~~sh
npm install --global @vedprakash-m/tenet@<pinned-version>
tenet --version
~~~

If the coordinator supplied a release tarball, verify its published checksum
before installing it:

~~~sh
gh release download <pinned-version> --repo vedprakash-m/tenet --pattern "vedprakash-m-tenet-<pinned-version>.tgz"
gh release download <pinned-version> --repo vedprakash-m/tenet --pattern "SHA256SUMS"
sha256sum -c SHA256SUMS
npm install --global ./vedprakash-m-tenet-<pinned-version>.tgz
~~~

Create the setup on a branch, review every proposed path and edit, then run the
documented setup commands:

~~~sh
tenet init
git add -A
git commit -m "Set up Tenet"
tenet onboard --inventory-only
~~~

If registry lookup is unavailable after the tool is installed, use
`tenet init --offline`. In an unattended terminal, add `--yes`. Neither flag is
part of the normal interactive setup.

The inventory-only command does not draft specifications. Run `tenet onboard`
to create the drafting assignment, ask the agent to draft the specifications,
then review and bless them before using `tenet check` as a setup gate. Running
`tenet check` immediately after inventory-only reports `TN-ONBOARD-REQUIRED`
(exit 1): the specifications haven't been drafted yet. It is not a failed install. Do not use that early
result as evidence for a verified change.

The setup commit above is required before onboarding: `onboard` reads `HEAD`
and reports uncommitted changes when setup is left unstaged.

Open the normal setup pull request. Merge it only after repository review and
the configured checks. Record the setup change separately from the 10 measured
changes.

## 3. Run the first 10 verified changes

For each change, use the project's normal branch and pull-request process:

1. Record the work identifier, task class, starting revision and applicable
   agent identity.
2. Ask the agent for the smallest change that meets the accepted requirement
   and its acceptance items.
3. Run `tenet check` locally while working. Run the configured verification on
   the pull-request candidate.
4. Keep the Tenet proof card, test report and review with the exact tested
   revision.
5. Record the terminal event. Count only `checked` or `integrated` with all
   required claims satisfied as a **verified change**. A draft, accepted
   implementation, merged code without required evidence and an abandoned
   attempt do not count.
6. Continue until the private change ledger has at least 10 verified changes.
   Keep every setup failure, rejected change and abandoned attempt in the
   attempt ledger even when it does not increase the verified-change count.

Use this minimum row shape:

| Change ID | Task class | Start revision | Candidate and attempt | Agent identity | Review minutes | Cost and source | Terminal event | Why it is verified |
|---|---|---|---|---|---:|---|---|---|

For review time, start when the reviewer opens the assigned decision work and
stop when they record the final review or decision. Exclude waits for another
person and record those waits separately. Mark cost `known`, `estimated` or
`unavailable`; never turn an unavailable cost into a zero.

Include rejected and abandoned attempts in attributable model and compute cost;
divide by verified changes. Keep accepted changes as a separate funnel count.

## 4. Run the comparison exercise

Do not inspect results while recruiting or pairing tasks. Before any participant
starts, freeze the comparison cases, matching rationale, condition order,
starting view, time limit and scoring key.

Use the same agent definition, model, harness, toolset and task class for the
two conditions. If a historical baseline cannot reproduce one of those
identities, label it observational and do not use it for a controlled speed
claim. Use comparable real tasks and record every deviation from the frozen
order.

Run the published
[decision-reconstruction exercise](../../tenet/packets/CP-0016-problem-validation-and-baselines/evidence/reconstruction-exercise.md).
Keep all attempts, including timeouts and incomplete answers. A case is correct
only when all 4 answers match the frozen key. Store the scorer's sources and
reasons with the private record. Compare medians only for correct cases; claim
faster reconstruction for V-H1 only when paired eligible samples have exactly
equal all-four correctness. Report V-H3's `≤5 minutes` and `≥95%` separately.

## 5. Keep records and share only approved fields

Keep raw run records, source links, checks, timing sheets and scoring material
inside the pilot repository or another storage location approved by the
project Owner. Tenet records use summaries, hashes and costs by default; never
put secrets in a run record.

The coordinator receives only the publication fields approved at intake. The
default summary boundary is:

- project pseudonym and coverage categories;
- pinned candidate identity and protocol version;
- hashed change and case identities;
- verified, accepted, rejected, timed-out and abandoned counts;
- per-question and all-four reconstruction correctness;
- median elapsed minutes for correct cases and sample size;
- aggregate review minutes and cost by `known`, `estimated` or `unavailable`;
- recorded deviations, limits and the day-30 outcome; and
- citations or source hashes needed to independently check the summary.

Do not send raw transcripts, issue bodies, source code, credentials, customer
data or unredacted repository URLs unless the Owner separately opts in with a
written purpose, audience, access list and retention period. Missing permission
means the field stays in the pilot.

Before sharing, the project Owner reviews a generated summary against the
approved field list and a second person checks the counts, medians and cost
denominators. Share only that reviewed summary.

## 6. Close the 30-day follow-up

The 30-day clock starts on the tenth verified change. On day 30, and no later
than day 37:

1. Confirm that the project's Tenet policy is still enabled.
2. Look for at least 1 additional verified change closed in the day-30 window.
3. Record `still using`, `stopped` or `unknown`. Installation, a command run or
   stated intent is not enough to record `still using`.
4. Record who made the observation, when it was checked and any cited change.
5. Stop sharing raw records when the agreed observation period ends.

## 7. Handoff to the coordinator

Send the Owner-approved summary, not the raw pilot. It must include:

- the frozen protocol and candidate;
- attempted and verified-change counts, including setup failures and
  abandoned work;
- the reconstruction results and pairing deviations;
- review-minute and cost denominators;
- the project categories and any uncovered category;
- the day-30 outcome; and
- publication or withdrawal decisions for every sensitive data class.

The coordinator will report this one project as one contribution to the wider
pilot program. It is not evidence that the result applies to every repository
or tool.

The experimenter writes one ledger entry. A person who did not run the scored
attempts independently checks calculations and citations, and the Owner approves
publication. Include abandoned setups, stopped projects, missing cost, comparison
limits and the exact contribution to V-H1's denominator.
