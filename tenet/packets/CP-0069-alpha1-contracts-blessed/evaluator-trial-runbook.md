# Evaluator trial runbook (`CP-0069`)

> Procedure for running the alpha.1 independent evaluator consistency trial under [plan.md §4](../../specs/plan.md#4-build-contract), [L-0037](../../ledger/L-0037-trial-accepted.md), and [L-0043](../../ledger/L-0043-owner-decisions-0.2.0.md) `OD-3`. Refreshed from [independent-cases-alpha.1.md](../CP-0067-groundwork-0.2.0/independent-cases-alpha.1.md#evaluator-trial-runbook) after aligning `pkg/conformance/evaluator-trial/` with `0.1.x` contracts and record formats (`TS §3`, `evidence.md §1`, `K §3`, `CP-0049`).

## Inputs

1. Start from a clean build of the repository (`npm ci && npm run build`) so `dist/sdk.js` and `dist/core/hash.js` exist.
2. Open two fresh, isolated sessions (**Session A** and **Session B**) of the same model family and effort level. Neither session may read the other's outputs, `pkg/conformance/evaluator-trial/expected.json`, `pkg/conformance/gate/`, `pkg/evals/`, or earlier trial logs.
3. Give each session **only**:
   - Fixture input: `pkg/conformance/evaluator-trial/history.yaml`
   - Normative rules:
     - `tenet/specs/tech-spec/kernel.md` §1–§2
     - `tenet/specs/tech-spec/algorithms.md` `ALG-06`, `ALG-07`
     - `tenet/specs/tech-spec.md` §3–§4, §6.1
     - `tenet/specs/tech-spec/contracts.md` §1, §11
     - `tenet/specs/tech-spec/evidence.md` §1, §3
     - `tenet/specs/tech-spec/ci.md` §1, §3, §6, §10
4. Have Session A and Session B write their JSON output and assumption log outside git-tracked paths (for example `.tenet/cache/evaluator-trial/session-a.json` + `.tenet/cache/evaluator-trial/session-a-notes.md`, and `session-b.json` + `session-b-notes.md`). `.tenet/cache/` is git-ignored.

## Session prompt

Paste this prompt into each fresh session, replacing `<SESSION>` with `a` or `b`:

```text
You are an independent evaluator for Tenet alpha.1 (Session <SESSION>).

Rules:
- Read ONLY these files:
  1. pkg/conformance/evaluator-trial/history.yaml
  2. tenet/specs/tech-spec/kernel.md (§1 and §2)
  3. tenet/specs/tech-spec/algorithms.md (ALG-06 and ALG-07)
  4. tenet/specs/tech-spec.md (§3, §4, and §6.1)
  5. tenet/specs/tech-spec/contracts.md (§1 and §11)
  6. tenet/specs/tech-spec/evidence.md (§1 and §3)
  7. tenet/specs/tech-spec/ci.md (§1, §3, §6, and §10)
- Do NOT read pkg/conformance/evaluator-trial/expected.json, pkg/conformance/gate/, pkg/evals/, or src/.
- Do NOT modify any tracked repository file.

Task:
1. Evaluate each entry in pkg/conformance/evaluator-trial/history.yaml under evaluations[] in exact order using the normative rules above.
2. Project the results to JSON matching this shape and write it to .tenet/cache/evaluator-trial/session-<SESSION>.json:
   {
     "evaluations": [
       {
         "id": "<evaluation.id>",
         "verdict": "advance | human gate | refuse",
         "disposition": "records | advises | blocks",
         "next": {
           "who": "<string or null>",
           "action": "<string>",
           "command": null
         }
       }
     ]
   }
3. Write every rule, default value, field meaning, or missing input you had to infer or invent (naming the evaluation ID and exact uncertainty) to .tenet/cache/evaluator-trial/session-<SESSION>-notes.md.
```

## Scoring

1. Serialize `expected.json`, `session-a.json`, and `session-b.json` using the repository's RFC 8785 implementation: `jcs(value)` in `src/core/hash.ts` (re-exported by `src/sdk.ts` and built to `dist/sdk.js`).
2. Run this comparison from the repository root:

PowerShell (Windows):

```powershell
@'
import { readFileSync } from "node:fs";
import { jcs } from "./dist/sdk.js";

const expected = jcs(JSON.parse(readFileSync("pkg/conformance/evaluator-trial/expected.json", "utf8")));
const sessionA = jcs(JSON.parse(readFileSync(".tenet/cache/evaluator-trial/session-a.json", "utf8")));
const sessionB = jcs(JSON.parse(readFileSync(".tenet/cache/evaluator-trial/session-b.json", "utf8")));

console.log({
  a_matches_expected: sessionA === expected,
  b_matches_expected: sessionB === expected,
  a_matches_b: sessionA === sessionB,
  expected_bytes: Buffer.byteLength(expected, "utf8"),
});
if (sessionA !== expected) console.error("Diff A vs expected:\n", sessionA, "\nvs\n", expected);
if (sessionB !== expected) console.error("Diff B vs expected:\n", sessionB, "\nvs\n", expected);
if (sessionA !== expected || sessionB !== expected || sessionA !== sessionB) process.exit(1);
'@ | node --input-type=module -
```

POSIX shell (`bash` / `zsh`, macOS and Linux):

```bash
node --input-type=module - <<'EOF'
import { readFileSync } from "node:fs";
import { jcs } from "./dist/sdk.js";

const expected = jcs(JSON.parse(readFileSync("pkg/conformance/evaluator-trial/expected.json", "utf8")));
const sessionA = jcs(JSON.parse(readFileSync(".tenet/cache/evaluator-trial/session-a.json", "utf8")));
const sessionB = jcs(JSON.parse(readFileSync(".tenet/cache/evaluator-trial/session-b.json", "utf8")));

console.log({
  a_matches_expected: sessionA === expected,
  b_matches_expected: sessionB === expected,
  a_matches_b: sessionA === sessionB,
  expected_bytes: Buffer.byteLength(expected, "utf8"),
});
if (sessionA !== expected) console.error("Diff A vs expected:\n", sessionA, "\nvs\n", expected);
if (sessionB !== expected) console.error("Diff B vs expected:\n", sessionB, "\nvs\n", expected);
if (sessionA !== expected || sessionB !== expected || sessionA !== sessionB) process.exit(1);
EOF
```

3. **Optional extended fixture check:** run the same two isolated sessions on [evaluator-trial-revise-decision-and-conflict](../../pkg/conformance/evaluator-trial/evaluator-trial-revise-decision-and-conflict/history.yaml) against [expected.json](../../pkg/conformance/evaluator-trial/evaluator-trial-revise-decision-and-conflict/expected.json) to cover `owner/request-decision`, `builder/revise`, and `owner/resolve`.
4. **Recording each invented rule:** Read `.tenet/cache/evaluator-trial/session-a-notes.md` and `session-b-notes.md`. Log every rule, default, or missing input either session invented in a scorer log (`tenet/packets/CP-0050-gate-rule-modes-level-and-rules/evidence/evaluator-trial-log.md` or equivalent) using one row per item:

   `| Item | Session (A/B/Both) | Evaluation ID | Rule or input invented | Changed behavior between A & B? | Spec fix (path:line) |`

## Pass rule

The trial passes only when all four conditions hold ([plan.md §4](../../specs/plan.md#4-build-contract), [L-0037](../../ledger/L-0037-trial-accepted.md)):

1. `jcs(sessionA)` equals `jcs(expected.json)` byte for byte (`a_matches_expected: true`).
2. `jcs(sessionB)` equals `jcs(expected.json)` byte for byte (`b_matches_expected: true`).
3. `jcs(sessionA)` equals `jcs(sessionB)` byte for byte (`a_matches_b: true`, exit code `0`).
4. Every invented rule logged by Session A or B is either fixed in the specifications before freezing `alpha.1`, or shown to be purely defensive with **zero divergent behavior** between A and B. Any rule that causes divergence between A and B, or differs from `expected.json`, fails the trial and requires a spec fix and a fresh re-run.
