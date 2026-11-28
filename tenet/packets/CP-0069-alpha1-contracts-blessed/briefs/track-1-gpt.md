# Track 1 (GPT) · write the settled alpha.1 contracts

**Branch:** `cp-0069/contracts` · **PR title:** `CP-0069 contracts: settle the alpha.1 build contracts (OD-1 to OD-12)` · AC-1, AC-2.

## The problem

Each of the five contracts in [plan/alpha.1.md](../../../specs/plan/alpha.1.md) says "Proposal (CP-0067, L-0043): the … rows and inventions in readiness-….md". To use one, a builder would have to read a long report and work out which proposals the Owner accepted. Write the result into the contracts and the spec sections they name, so that a builder needs only the contract and the sections it lists.

## Sources

- **The two readiness reports**, [readiness-cp-0049-cp-0007.md](../../CP-0067-groundwork-0.2.0/readiness-cp-0049-cp-0007.md) and [readiness-cp-0050-cp-0019-cp-0008.md](../../CP-0067-groundwork-0.2.0/readiness-cp-0050-cp-0019-cp-0008.md). For each field they give a verdict, its evidence and proposed text, plus the inventions.
- **The Owner's choices**, in [owner-decisions.md](../../CP-0067-groundwork-0.2.0/owner-decisions.md) and [L-0043](../../../ledger/L-0043-owner-decisions-0.2.0.md). Where a report offered more than one option, OD-1 to OD-12 say which one the Owner chose.
- **The independent-case audit**, [independent-cases-alpha.1.md](../../CP-0067-groundwork-0.2.0/independent-cases-alpha.1.md), for places where a case and a contract disagree. The contract text you write decides. List each such place in your report, so track 2 can fix the case.

## What to write

**Part A, now.** These files don't overlap track 4's:
- **`plan/alpha.1.md`.** In each of the five contracts:
  - replace every field rated gap, stale or conflict with settled text;
  - remove the "Proposal" sentence;
  - keep the eight-field shape (plan §4).

  Where an OD accepted an invention, state it as a rule. Where no OD covers one and the report marks it as an Owner question, stop and ask (common brief).
- **`tech-spec.md` §3** for OD-6: a `git-tree` subject is identified by ALG-01's filtered SHA-256. Also any §4, §5, §6 or §8 text the settled contracts rely on.
- **`tech-spec/agents.md` §5** for OD-2: the default loop step cap is 20.
- **`tech-spec/kernel.md` §1 to §4,** where the text doesn't already say these:
  - OD-5: `TN-EV-ORPHAN` warns and holds;
  - OD-7: `reduce()` follows cause only, and a `resolve` event becomes the conflict's head.
- **Where a settled contract needs them to agree:** `tech-spec/algorithms.md` ALG-01, ALG-05, ALG-06 and ALG-07, `tech-spec/evidence.md` §1, and `tech-spec/messages.md` §3.

**Part B, after track 4's trim merges.** Rebase on `main`, then:
- **`tech-spec/ci.md` §3:** the single forge-event trigger table (OD-8).
- **`tech-spec/contracts.md` §5:** the board fields from OD-10, OD-11 and OD-12. These are additions only, and `schema_version` stays 1.
- **`tech-spec/contracts.md` §13:** every new error code the contracts name, with its exit code and message. For example: `TN-EV-ORPHAN`, `TN-EV-DUP`, `TN-EV-CYCLE`, `TN-EV-CROSS-WORK`, `TN-EV-NO-CREATE`, `TN-EV-RESOLVE`, `TN-POLICY-RULE-DECISION`, `TN-GATE-SELF-WAIVE`, `TN-BACKTEST-INCOMPLETE`, `TN-DEC-*` and `TN-RECORD-TIP`.
- **`tech-spec/contracts.md` §14:** loops.

You can push parts A and B as two steps of one pull request, or as two pull requests. Say which in your report.

## Budgets

Every file you change stays under 90% of its budget. The budget for `plan/alpha.1.md` is 6,000 tokens. If the settled contracts don't fit:
- split the file into parts by packet, under the rollover rule (`tech-spec.md` §9);
- keep `alpha.1.md` as the index;
- update CP-0069's scope list in [definition.md](../definition.md).

Report the token counts.

## Checks

- No contract contains "Proposal" or points to a readiness report for a rule: `rg -n "Proposal|readiness-" tenet/specs/plan/alpha.1.md` finds nothing.
- Each contract's *Needs* names every section a builder must read, and CP-0069's scope list contains each of them.
- `node dist/cli.js check` has no new finding.
- Your report has a table with these columns: contract · field · old verdict · now settled by (an OD or a report row).
