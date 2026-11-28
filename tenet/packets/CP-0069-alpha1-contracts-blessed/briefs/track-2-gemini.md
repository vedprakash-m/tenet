# Track 2 (Gemini) · refresh the alpha.1 independent cases (OD-3)

**Branch:** `cp-0069/cases` · **PR title:** `CP-0069 cases: refresh the alpha.1 independent cases` · AC-4.

You are the independent case writer. Your cases test what the specifications say, not what any builder's code does. No alpha.1 code exists yet.

## The problem

Your CP-0067 audit, [independent-cases-alpha.1.md](../../CP-0067-groundwork-0.2.0/independent-cases-alpha.1.md), did two things:
- it rated each case in `kernel-schemas`, `events`, `gate`, `decisions`, `full-board` and `evaluator-trial` as matches, stale, conflict or unclear;
- it listed what has drifted since 0.1.0 and 0.1.1.

Under OD-3, the Owner chose that you refresh the cases to today's record formats before any build or evaluator trial. OD-4 also changes `kernel-schemas/n06`: it drops `pointer`, and the pointer goes in the `TN-SCHEMA` message.

## Sources, in this order

1. The specification text on `main`.
2. [L-0043](../../../ledger/L-0043-owner-decisions-0.2.0.md): OD-1 to OD-12.
3. Track 1's pull request, `CP-0069 contracts: …`, once it's open. It writes the settled contracts. Use its text for anything the specs on `main` leave open. If its text and a case disagree, and the spec plainly supports the case, report it. Don't change the case to match.

## What to do

1. **Stale and conflict rows** in your audit: fix each case, or explain in your report why it stays. Follow the OD where one applies.
2. **Unclear rows:** fix the case if the settled contract now decides it. Otherwise list it as an Owner question.
3. **Drift rows:** update the cases so the records they read are in the formats 0.1.x writes today.
4. **Untested rules:** for each suite, add a case for each of the three most important untested rules from your audit, named as the audit proposed.
5. **The evaluator trial:** bring `history.yaml` and `expected.json` in line with the settled contracts. Write the updated runbook from your audit report in a new file, `tenet/packets/CP-0069-alpha1-contracts-blessed/evaluator-trial-runbook.md`.
6. **`pkg/conformance/INDEPENDENT.md`:** update each suite's rows and counts.

Each case keeps its folder shape: its `input…` files, `expected.json`, and a README line naming the clause it tests, as path and section.

## Checks

- `npm test` passes. Cases for code that doesn't exist yet stay pending, as they are today. Don't turn any on.
- Your report has a table with these columns: suite · case · before (matches / stale / conflict / unclear / new) · now · the clause it tests.
