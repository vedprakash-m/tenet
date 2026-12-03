# 0.2.0 Backtest Results (`cohort-2026-11-29`)

Run under [L-0051](../../../../tenet/ledger/L-0051-backtest-rerun-and-renamed-tests.md), [L-0052](../../../../tenet/ledger/L-0052-backtest-policy-source.md), [kernel.md §4](../../../../tenet/specs/tech-spec/kernel.md#4-alpha1-backtest), and the [CP-0016 timing method](../../../../tenet/packets/CP-0016-problem-validation-and-baselines/evidence/backtest-method.md) on `main` (`b39b323` / `3040081`).

Draft [PR #114](https://github.com/vedprakash-m/tenet/pull/114) remains the disclosed pilot (`L-0051 B-3`) and is not alpha.1 evidence.

## Summary

- **Cohort verification:** `node pkg/evals/backtest/cohort-2026-11-29/collect.mjs --verify` passed (`verified cohort=100 candidates=289 excluded=98`).
- **Policy source check:** `tenet/specs/tech-spec.md`, §6 digest, `kit/defaults/tenet.yaml`, and `kit/packs/minimal/pack.yaml` match [policy.yaml](policy.yaml) (`standard: "~0.2"`, `level: protect`, `policy_revision: sha256:5b53e4259f29ee04fe81ba212f50cb13b7ba94bc2e4056ecb480e9f5a447adce`).
- **Replay verdicts (100 PRs):** `98` `advance` (`disposition: records`), `2` `refuse` (`disposition: blocks`), `0` `human gate`, `0` unassessable.
- **False blocks:** **`1` per 100** (`numerator: 1`, `denominator: 100`, `coverage: 100`). **Mean active Tenet time:** **0.2 minutes per PR** (20 minutes in total; the 2 blocked PRs at 10 minutes each by Owner estimate, [L-0054](../../../../tenet/ledger/L-0054-backtest-timing-estimate.md)).
- **Validation:** [manifest.json](../../../../test/kernel/gate/backtest/manifest.json) is complete; `validateBacktest(manifest)` passes both thresholds.

## Per-rule breakdown

| Rule | Mode (`protect`) | Applicable cases | Refusals / Human gates | Warranted | False blocks | Notes |
|---|---|---:|---:|---:|---:|---|
| `tests-not-weakened` | `enforce` | 100 | 2 (`#5863`, `#5825`) | 1 (`#5825`) | 1 (`#5863`) | 0 `tests-renamed` notes; 0 `tests-consolidated` notes; 0 `not_checked` languages |
| `protected-surfaces` | `enforce` | 0 | 0 | 0 | 0 | Checked `record.files` and `git diff --name-status` across all 100 PRs against `policy.yaml` `protect` paths |
| Remaining 10 rules | — | 0 | 0 | 0 | 0 | No inputs in source history or no mode at `protect` (`policy.yaml`) |

## Adjudication of enforced refusals

1. **`microsoft/BotFramework-WebChat#5863`** (`5c3b7ac2c104f271f47e2dc1bbaa328a03d2eb08`) — **False block (`warranted: false`)**
   - **Rule / finding:** `tests-not-weakened` (`TN-GATE-CLAIM`, ALG-09 `removed-tests`) on `packages/component-better-link/src/betterLinkDocumentMod.rel.spec.ts` (`should have "rel" attribute set to "noopener noreferer"`) and `betterLinkDocumentMod.target.spec.ts` (`should have "target" attribute set to "noopener noreferer"`).
   - **Reasoning:** Both tests were rewritten solely to fix the spelling typo `noopener noreferer` → `noopener noreferrer` in the test title and expected assertion value, keeping identical attribute checks; ALG-09 flagged `removed-tests` because the trimmed assertion literal changed alongside the title.

2. **`microsoft/BotFramework-WebChat#5825`** (`caa3ba3889e11cdaca71b5ffff59c897529c3c44`) — **Warranted block (`warranted: true`)**
   - **Rule / finding:** `tests-not-weakened` (`TN-GATE-CLAIM`, ALG-09 `file-deleted`) across 3 deleted `.spec.js` files:
     - `packages/component/src/Utils/addTargetBlankToHyperlinksMarkdown.spec.js` (4 tests) — rewritten 1-for-1 in `packages/component/src/Utils/addTargetBlankToHyperlinks.spec.ts`.
     - `packages/component/src/Utils/updateMarkdownAttrs.spec.js` (2 tests: `add "rel" and "target" attributes`, `replace "href" attribute`) — deleted along with `updateMarkdownAttrs.js` (`markdown-it` helper).
     - `packages/component/src/Utils/walkMarkdownTokens.spec.js` (1 test: `walk every node and add class="markdown"`) — deleted along with `walkMarkdownTokens.js` (`markdown-it` helper).
   - **Reasoning:** Under the frozen `policy.yaml` adjudication standard ("Warranted when at least one named test or parameterized case stopped running, or the behavior it asserted was dropped or reversed"), `updateMarkdownAttrs.spec.js` and `walkMarkdownTokens.spec.js` removed 3 named tests without a rewrite retaining those checks or a recorded waiver at decision time.

## Owner timing (`CP-0016` / `L-0051 B-5` / L-0054)

- **98 passing PRs (`advance` / `records`):** Candidate measured `0` active minutes each (no Tenet prompt or finding).
- **2 blocked PRs, 10 active minutes each (Owner estimate, L-0054):**
  1. **`microsoft/BotFramework-WebChat#5863`** (`5c3b7ac2c104f271f47e2dc1bbaa328a03d2eb08`) — Inspect the `removed-tests` finding on `betterLinkDocumentMod.{rel,target}.spec.ts`, verify both typo-fix tests still check the attribute behavior, and record `/tenet not-useful` or a scoped waiver for `tests-not-weakened`.
  2. **`microsoft/BotFramework-WebChat#5825`** (`caa3ba3889e11cdaca71b5ffff59c897529c3c44`) — Inspect the 3 `file-deleted` findings, confirm `addTargetBlankToHyperlinks.spec.ts` covers the 4 hyperlink checks and `updateMarkdownAttrs.js` / `walkMarkdownTokens.js` were intentionally retired with `markdown-it`, and issue a scoped waiver for `tests-not-weakened`.
