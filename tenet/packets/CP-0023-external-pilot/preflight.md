# CP-0023 preflight

CP-0023 is still parked. Its definition is a stub, so the contract is the row in
[plan 0.1.x](../../specs/plan/0.1.x.md). This preflight identifies decisions that
must be settled at Shape. It does not select a pilot, start one, move the packet,
or authorize a V-H1 claim.

CP-0023 must use the published
[decision-reconstruction exercise](../CP-0016-problem-validation-and-baselines/evidence/reconstruction-exercise.md)
from CP-0016. The exercise already freezes the case set, scoring key, start view,
timer and independent scoring. The pilot record should preserve those artifacts
and report every attempt, including timeouts and incomplete cases.

| # | Interface | Conflict or Owner question | Citation |
|---|---|---|---|
| E1 | Entry gate | `packet.yaml` waits for both CP-0016 and CP-0024, but the 0.1.x plan's `Needs` column names only CP-0016. Is CP-0024 an actual blocker, or does the packet metadata need to remove it? The ready-for-pilot checklist also gates running software from being reviewed as the pilot. | [packet](packet.yaml), [CP-0024](../CP-0024-release-0-1-0/packet.yaml), [plan 0.1.x, CP-0023](../../specs/plan/0.1.x.md), [plan §1](../../specs/plan.md#1-milestones) |
| E2 | Project denominator | V-H1 requires 3 projects, each closing at least 10 verified changes, with at least 1 run by someone outside the steward. The CP-0023 row says "one project outside the steward's own" closes at least 10. Does CP-0023 itself produce one of three projects, while other evidence packets produce the rest, or must this packet collect all three? | [V-H1](../../vision.md#horizons), [plan 0.1.x, CP-0023](../../specs/plan/0.1.x.md) |
| E3 | Coverage matrix | The same plan row starts with one project and also calls for pilots across a service, a library, a multi-owner repository and a data or infrastructure project. Are those four required examples, a minimum stratified sample, or alternatives from which one is selected? The answer must name the required number of projects and changes before recruitment. | [plan 0.1.x, CP-0023](../../specs/plan/0.1.x.md) |
| E4 | Pilot selection | OQ-05 remains open: which external project is piloted for 0.1.x? Shape needs a named project, an accountable Owner, a project contact, a permitted observation window and written confirmation that the project's records may be used for this experiment. | [OQ-05](../../specs/prd/decisions.md#9-open-questions) |
| E5 | Verified change | The plan says "verified changes" and "accepted changes", but V-H1 counts projects only at the verified-change threshold. A verified change is `checked` or `integrated` with satisfied claims, while "accepted" is not the same outcome. Shape must say whether acceptance is a separate funnel count and which event closes each count. | [plan 0.1.x, CP-0023](../../specs/plan/0.1.x.md), [tech spec §8, flow and metrics](../../specs/tech-spec.md#8-views) |
| E6 | Comparison unit | The plan requires the same agent and task classes with and without Tenet. What fields freeze identity before the comparison: agent definition, model, harness, toolset and task class, and can historical "without Tenet" work be paired with a later run? If the same version cannot be replayed, the pilot must label the comparison observational rather than controlled. | [plan 0.1.x, CP-0023](../../specs/plan/0.1.x.md), [R-206](../../specs/prd/tooling.md), [V-M1](../../vision.md#outcome-metrics) |
| E7 | Pairing and order | CP-0016 requires comparable real changes and, where practical, alternating conditions and rotating cases. How many paired tasks are required per agent/task-class cell, who can be a participant more than once, and what deviation threshold prevents a result from being pooled? The definition must set this before seeing outcomes. | [R-075](../../specs/prd/tooling.md), [reconstruction exercise](../CP-0016-problem-validation-and-baselines/evidence/reconstruction-exercise.md) |
| E8 | Correctness and time | V-H1 compares reconstruction speed at equal correctness; the exercise calls a case correct only when all four answers match and reports median time only for correct cases. Which sample, test or decision rule will establish "equal correctness" when the pilot has finite and perhaps unequal samples? V-H3's `≤5 minutes` and `≥95%` are reported separately, not substituted for V-H1. | [V-H1 and V-M1](../../vision.md), [reconstruction exercise](../CP-0016-problem-validation-and-baselines/evidence/reconstruction-exercise.md) |
| E9 | Human time and cost | The plan compares review minutes and cost, and the V-H1 proving counts abandoned work and projects that stop. Shape must define the clock for "review minutes", the owner of each timing record, the outcome denominator for cost, the allowed `known`, `estimated` and `unavailable` states, and which failed, rejected or abandoned attempts remain in the denominator. | [plan 0.1.x, CP-0023](../../specs/plan/0.1.x.md), [R-073](../../specs/prd/tooling.md), [V-M7](../../vision.md#outcome-metrics) |
| E10 | Thirty-day use | "Use after 30 days" and V-H1's "every Owner still using it 30 days later" need an observable definition. Does active use mean a change closed, a command run, a subscription kept or stated intent to continue, and does the 30-day clock start at install or at the tenth verified change? | [V-H1 and V-M8](../../vision.md), [plan 0.1.x, CP-0023](../../specs/plan/0.1.x.md) |
| E11 | External data | The pilot is outside the steward's repository and may contain sensitive work. Which summary fields, source hashes and citations may be published, which raw records stay in the pilot repository, and what opt-in is needed before any transcript or sensitive input is retained? Run records keep summaries, hashes and costs by default; they never write secrets. | [R-105 and R-107](../../specs/prd/tooling.md), [reconstruction exercise](../CP-0016-problem-validation-and-baselines/evidence/reconstruction-exercise.md) |
| E12 | Result record | The proving requires one ledger entry. It must disclose the frozen protocol, project denominator, project types, sample sizes, abandoned setups, comparison limits and 30-day follow-up, and it must avoid treating the Tenet evidence as a guarantee stronger than the observed project sample. Who writes the ledger entry, and who independently checks the calculations? | [plan 0.1.x, CP-0023](../../specs/plan/0.1.x.md), [V-H1](../../vision.md#horizons), [RK-09 and RK-19](../../specs/prd/decisions.md) |

## Shape gate

CP-0023 is ready to leave preflight only when the Owner:

1. settles E1–E12 in the packet definition or a linked decision;
2. confirms the named project and its permission to publish the agreed fields;
3. freezes the paired-task and reconstruction protocols before pilot results exist;
4. shows how the selected sample fits the V-H1 denominator rather than redefining it;
5. records the 30-day follow-up owner and calendar date.
