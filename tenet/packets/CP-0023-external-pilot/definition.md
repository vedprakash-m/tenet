---
packet: CP-0023
version: 0
---
# CP-0023 definition · External pilot

> Proposed Shape memo for the Owner. This memo does not start a pilot, name a
> project or claim V-H1.

## Intent

Run the published decision-reconstruction exercise in one project outside the
steward's own repositories and use the same project to observe at least 10
verified Tenet changes. The pilot must support, but cannot by itself satisfy,
the V-H1 requirement for 3 projects. The result is evidence for a bounded
sample, not a general guarantee.

The project is selected only after the Owner approves this memo. Selection
requires a named project, accountable project Owner, local contact, permitted
observation window and written permission to publish the agreed summary fields.

## Recommendations

| # | Question | Recommended rule |
|---|---|---|
| E1 | Is CP-0024 a blocker? | Keep CP-0016 and CP-0024 as blockers. CP-0016 supplies the frozen exercise; CP-0024 must make the exact pilot candidate installable and reproducible. If the pilot uses a pre-release candidate, the plan and packet must still pin its version, commit, source and package integrity before recruitment. The Owner may remove CP-0024 only by an approved plan clarification. |
| E2 | What denominator does this packet provide? | CP-0023 contributes 1 qualifying project to V-H1's 3-project denominator. It does not collect the other 2 projects. The V-H1 ledger must combine records for all 3 and mark this project's contribution. A project qualifies only when an Owner outside the steward's pilot operation closes at least 10 verified changes and the 30-day follow-up is complete. At least 1 of the 3 projects must be run by someone other than the steward. |
| E3 | What is the coverage matrix? | Treat service, library, multi-owner and data or infrastructure as coverage categories for the 3-project program, not 4 projects required from CP-0023. A project may cover more than 1 category when the frozen project description supports it. The combined ledger must show all 4 categories or label uncovered categories; it cannot infer a claim from this pilot alone. |
| E4 | What selects a pilot? | Do not recruit from convenience alone. The Owner must select a real, non-archived project with at least 1 decision maker, a repeatable verification command, 10 plausibly deliverable changes in the window, no unresolved repository-use restriction and a contact willing to record review minutes and approve the publication boundary. Name the project in a separate Owner decision before work begins. |
| E5 | What closes the change count? | Count only a `checked` or `integrated` change with satisfied claims as a verified change. `accepted`, merged code, an unverified implementation and a draft do not count. Report accepted changes as a separate funnel count and include the terminal event and change identifier for each count. |
| E6 | What is the comparison unit? | Freeze the agent definition and its model, harness, toolset and task class in the agent card before either condition runs. Freeze the task class, repository revision and visible inputs too. Historical work is permitted only as an observational baseline; label it unpaired and exclude it from a controlled V-H1 speed claim when the same identities cannot be reproduced. |
| E7 | How are tasks paired and ordered? | Before seeing results, assign at least 2 comparable real tasks to each agent-and-task-class cell in each condition. Use a named pairing rationale and the same starting revision, fixtures and stop rules. For reconstruction, freeze at least 12 case attempts with equal numbers of sufficient-evidence and unresolved cases. Alternate conditions and rotate paired cases across participants where practical; every deviation, repeated participant and incomplete pair is reported. Pool only cells with the same frozen identity and pairing rules. |
| E8 | How are correctness and time compared? | A reconstruction case is correct only when all 4 scored answers match the frozen key. Report correctness for all attempts, including timeouts and incomplete submissions, and median minutes only for correct cases. Claim faster reconstruction for V-H1 only when the paired eligible sample has exactly equal all-four correctness and the Tenet median is lower. Otherwise report the direction and sample without an equal-correctness speed claim. Report V-H3's `≤5 minutes` and `≥95%` separately. |
| E9 | How are human time and cost recorded? | A reviewer starts the clock when they open the assigned decision work and stops it when the final review or decision is recorded. Exclude time waiting for another actor and time unrelated to the change; retain both spans as diagnostics. The participant records minutes; the project Owner checks the record. Cost per outcome is all attributable model and compute cost for started attempts divided by verified changes, so rejected and abandoned attempts remain in the numerator. State each cost as `known`, `estimated` or `unavailable` with source; do not impute `unavailable`. |
| E10 | What counts as use after 30 days? | Start the 30-day clock at the tenth verified change. At days 30–37, count the project as still using Tenet only when its policy remains enabled and it has closed at least 1 additional verified change in that window. A command run, subscription, installation or statement of intent alone does not count. If no decision is observable by day 37, record `unknown`; it is not a success. |
| E11 | What may be published? | Publish a project pseudonym, category, candidate identity, aggregate samples and outcomes, hashed change and case identities, protocol version, deviations and citations that identify the public evidence class. Keep raw records in the pilot repository under its normal access policy. Never publish secrets or transcripts. Retain or quote a transcript only with separate written opt-in that names purpose, access and retention period. |
| E12 | Who writes and checks the result? | The experimenter writes 1 ledger entry from frozen records. A person who did not run the scored attempts independently checks the calculations, denominators and citations. The Owner approves the publication. The entry must state abandoned setups, projects that stopped, missing cost, comparison limits, 30-day follow-up and the exact fraction of the V-H1 sample contributed by this pilot. |

## Pilot protocol

Before recruitment, the Owner records:

1. the pinned Tenet candidate, repository revision, package integrity and
   host versions;
2. the named project's Owner, contact, project categories and publication
   permission;
3. the agent cards, task classes, paired tasks, reconstruction cases, time
   limit, participant IDs and frozen scoring key;
4. the calendar window for verified changes and the 30-day follow-up owner and
   due date; and
5. the independent checker and the summary fields approved for publication.

The same protocol is used for every comparison. Run every attempt, including a
timeout or incomplete submission. Do not discard a setup failure because it is
inconvenient; record it as abandoned and state its stage.

## Required outputs

CP-0023 closes only with:

- the frozen protocol and permission record;
- 10 or more verified-change identifiers, with the accepted-change funnel
  shown separately;
- the reconstruction data sheet, frozen key, per-question and all-four
  results, timeouts, elapsed minutes and deviations;
- review minutes and cost by outcome with `known`, `estimated` or
  `unavailable` sources;
- a 30-day use record and any stopped project;
- the raw-record retention and publication decision for sensitive inputs; and
- 1 ledger entry and independent calculation check.

These outputs do not waive any claim, task or protection in the selected
project. The pilot stops if publication permission is withdrawn, the required
records cannot be collected without sensitive-data exposure, or a frozen
comparison identity can no longer be reproduced.

## Owner decision

The Owner must approve or amend E1–E12, then name the pilot project and confirm
the protocol's dates, contact and publication boundary. Approval of this memo
does not move the packet from `parked`; the packet's normal move rules still
apply.
