# Evaluator trial log (`CP-0069`, alpha.1)

Run under [evaluator-trial-runbook.md](../evaluator-trial-runbook.md) on 2026-11-30.

| Field | Value |
|---|---|
| Repository commit | `fbb187c` (main), clean `npm ci && npm run build` |
| Fixture | `pkg/conformance/evaluator-trial/history.yaml`, sha256 `31b6f5e8605a2661d20d22a282eb17c2ace40db9730c8ddf51bb14da398531eb` |
| Expected | `pkg/conformance/evaluator-trial/expected.json`, sha256 `9da41dae1e82eeae2e1c2d9d7cb0f934771d977066adca77301270accb9d00f5` |
| Sessions | Two fresh, isolated sessions of the same model family and effort (Grok 4.7, high), given only the runbook prompt; neither saw the other's output |
| Scorer | The coordinating session, which was not an evaluator, using the runbook's comparison script (`jcs` from `dist/sdk.js`) |
| Raw outputs | [session-a.json](evaluator-trial/session-a.json), [session-a-notes.md](evaluator-trial/session-a-notes.md), [session-b.json](evaluator-trial/session-b.json), [session-b-notes.md](evaluator-trial/session-b-notes.md) |

The model named above is a record of this run, not a requirement (PRD R-003).

## Result

| Condition | Result |
|---|---|
| 1. `jcs(sessionA)` equals `jcs(expected)` | pass |
| 2. `jcs(sessionB)` equals `jcs(expected)` | pass |
| 3. `jcs(sessionA)` equals `jcs(sessionB)` | pass |
| 4. Every invented rule fixed, or defensive with zero divergence | pass: all 6 evaluations agree byte for byte, so no logged item changed behavior between A and B or against `expected.json` |

**The trial passes.** The optional extended fixture was not run.

## Invented rules

Duplicates across the two notes files are merged into one row. None changed behavior, so none blocks alpha.1. The spec-fix column names the section a clarification belongs in; those fixes are proposed as follow-up, not made here.

| Item | Session (A/B/Both) | Evaluation ID | Rule or input invented | Changed behavior between A & B? | Spec fix (path:line) |
|---|---|---|---|---|---|
| 1 | Both | description-edited, waiver-expired | Evidence with `result: inconclusive` and zero executed cases treated as unsatisfied (next `ci/wait-for-evidence`), not failed or unknown | No | `tenet/specs/tech-spec/algorithms.md` ALG-07: map `inconclusive` |
| 2 | Both | description-edited, waiver-expired | An omitted `valid_until` treated as no deadline, not as a missing input | No | `tenet/specs/tech-spec/kernel.md` §2: default for an absent validity interval |
| 3 | Both | initial-waived, old-policy-pass, fresh-evidence | `advance` projected as `who: null`, `action: "advance"` | No | `tenet/specs/tech-spec/kernel.md` §2: state the `advance` projection |
| 4 | B | description-edited, waiver-expired, policy-changed | Token `ci/wait-for-evidence` split into `who: "ci"`, `action: "wait-for-evidence"` | No | `tenet/specs/tech-spec/kernel.md` §2: state the `next` field mapping |
| 5 | A | description-edited | A waive whose `scope.acceptance_digest` differs from the evaluation's is out of scope | No | `tenet/specs/tech-spec.md` §4: define scope matching for waives |
| 6 | B | initial-waived | The claim's owner (`operator`) may waive because they are not `author_of_change` | No | `tenet/specs/tech-spec.md` §6.1: decision rights for waive |
| 7 | B | initial-waived | `{strength: forge-verified, via: review}` with a matching subject meets the waive proof without a reviewed-commit or evaluation binding | No | `tenet/specs/tech-spec/ci.md` §6: waive recording requirements |
| 8 | B | policy-changed | Evidence whose policy digest differs is stale (next `ci/wait-for-evidence`), not ALG-07 row 3 | No | `tenet/specs/tech-spec/algorithms.md` ALG-07: next action on policy-digest mismatch |
| 9 | B | fresh-evidence | With a co-visible stale record, the agreeing fresh record satisfies the claim | No | `tenet/specs/tech-spec/kernel.md` §2 / ALG-07: combining several evidence records on one claim |
| 10 | B | all six | Stop threshold `failing_evaluations: 3` not applied, since no counter is recorded | No | `tenet/specs/tech-spec.md` §6.1 / ALG-07: define a failing evaluation |

## Housekeeping found

The runbook says `.tenet/*` is git-ignored; `.gitignore` ignores only `.tenet/health/` and `.tenet/health-suite-time.json`. Session outputs were left untracked and are copied here as evidence.
