---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# Escalation: three CP-0065 cases disagree with the proposed answers or cannot be told apart

> Work item: `CP-0065` · Stop signal: `conflicting requirements` · Lowest level that can decide: `owner`

## What was attempted

- Built the paired-hunk ratchet (`src/verify/health-paired.ts`, wired into `src/verify/health.ts`) using the recommended answers in the unapproved decision brief, PR #153 (`tenet/specs/tech-spec/health-followon-decisions.md`, CP-0065 §§1–6).
- Ran every independent case in `pkg/conformance/health-cp-0065/` (PR #147, branch `flash/health-followon-cases` at `515d034`) through `test/health/cp-0065/conformance.test.ts`. Ten cases pass. Three run as `todo` because their expected result contradicts #153 or carries no input that separates it from another case.

## Where it rubs

1. **`n02-wrong-base-evidence` and `n03-absent-base-evidence`.** Both cases expect `{"status": "refused"}`. #153 CP-0065 §3 says old-evidence failures use `TN-HEALTH-PROVENANCE`, reasons `wrong-base-report` and `missing-base-report`, and "Applicable paired enforcement is `unknown` and blocks via `TN-GATE-UNKNOWN`". The core health result (health §2, CP-0039) has no `refused` status. The build returns `status: "unknown"`, `code: "TN-HEALTH-PROVENANCE"`, no gate credit, and blocks when the indicator is applicable and enforced. The `reason` text matches the cases.
2. **`p09-stale-report-digest`.** The case gives `base_report_digest: "sha256:old"` and `tested_report_digest: "sha256:stale"` with no report bytes and no expected digest. `p04-report-digest-binding` gives two different digests in the same shape and expects `holding`. No rule can separate the two without reading the word "stale" in the value. The build detects a stale tested report when the map's `tested_report_sha256` differs from the digest of the admitted tested report bytes, or when the map names another tested commit (reason `stale-base-report`, text matching the case). A separate test pins that behavior.
3. **Unaddressed or partly addressed questions.** #153 answers `QUESTIONS.md` items 1–6. Item 7 (which digest binds the map) follows from §2. Item 8 (renames) follows from §5. Item 9 (wrong hunk scope: refusal or unknown) is only implied by §5 "refuse swapped locations". The build returns `unknown` with `TN-HEALTH-PROVENANCE` and reason `wrong-hunk-scope`, a token #153 does not list.

Interpretations the cases needed (no conflict, but not stated anywhere):

- Cases with no `allowed_count` (`p01`, `p03`, `p05`): the test adapter sets the committed allowance to the base occurrence count, so the baseline matches the base report.
- `p06-absent-matrix-supervision`: `matrix_supervision: false` is read as "protected supervision is required and not proved", which #153 §6 sends to `unknown`. The evaluator itself never requires supervision before CP-0064, so a single complete report per side earns credit.
- The target opt-in `paired_hunks: true` (#153 §6) is added to the `finding_set` indicator in `kit/schemas/tenet-yaml.json`. The build contract's *Owns* names only `health-input.json` and the bundle schema.

## Update after #147 landed on main (2026-12-09)

- `p06-absent-matrix-supervision` now expects `depends_on: CP-0065 Q6` alongside the same status and reason. Only the unapproved #153 §6 answers Q6, so `p06` runs as `todo` with the case unchanged.
- `p09-stale-report-digest` now expects `depends_on: CP-0065 Q7`. It was already `todo` (item 2 above).

## Resolution

1. Stop: keep the three cases as `todo` and the PR unmerged on these points until decided.
2. Approve #153 CP-0065 §3 as written and change `n02` and `n03` to expect `unknown` (with `TN-HEALTH-PROVENANCE`), and give `p09` the tested report bytes or the digest the map must match.
3. Keep the cases and amend #153 to add a `refused` status to the health result, with its card section and gate effect.

## Completeness checklist

- [x] Quotes exact conflicting specification lines with their IDs (`R-175`, #153 CP-0065 §3, health §2)
- [x] Names the stop signal and evidence (`test/health/cp-0065/conformance.test.ts` todo entries)
- [x] Names the lowest level (`owner`) that can resolve it
- [x] Lists `stop` as the first option
