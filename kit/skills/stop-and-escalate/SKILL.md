---
name: tenet-stop-and-escalate
description: Stop and ask for a decision when work keeps failing, requirements conflict, or finishing would need a changed test, acceptance item or specification.
---
# Stop and escalate (`tenet-stop-and-escalate`)

## Activate when

- Three evaluations have failed.
- The same failure has repeated three times.
- You have switched between two approaches twice.
- A blessed requirement conflicts with the task.
- Passing needs a changed test, acceptance item or specification.
- The work is over its appetite.

## Do not activate when

- A check failed fewer than three times and there is a clear next step.
- A specification change the task already asks for or allows.
- An ordinary review finding you can fix within your assignment.

Where the project's policy sets a different number of failing evaluations, follow the policy.

## Steps

1. **Stop first.** Do not try another fix. Never delete, skip or weaken a test to get past the problem, and never pick between conflicting requirements yourself.
2. **Gather the facts:** what you tried, the failing checks or runs, and the exact conflicting lines with their IDs. If you do not know something, write that it is unknown.
3. **Report it.**
   - For a work item: run `tenet escalate --reason "<one line>" --work <work>`. It blocks the item and writes a report.
   - Where `escalate` refuses, as for pull-request work (`pr-<n>`), or the command is unavailable: write the same report as a question in the pull request.
4. **Complete the report** using the headings of the escalation template: what was attempted, where it rubs, resolution (list stop first, then your recommendation) and the completeness checklist. Name the lowest level that can decide.
5. **Wait.** Do not resume until someone with the right to decide has answered. Do not answer your own escalation or move the item back yourself.
