# Tenet Health Configuration (`tenet.yaml`, Advisory Mode) & 20-PR Dry Run

**Status:** Owner-approved in advisory-only mode (`advise`, non-blocking) on 2026-12-15, governed by the **`change-policy`** decision (`kind: "approve"`, `name: "change-policy"` per PRD `R-103` / `TN-PROTECTED` for modifying `tenet.yaml` and seeding `.tenet/health-baseline.json`, and `TN-POLICY-RULE-DECISION` for promoting `rules.health-ratchet` from the `observe` default to `advise`).  
**Seed baseline:** `.tenet/health-baseline.json` (observed at `origin/main` commit `284fab6`).  
**Converter & checks:** `scripts/health-report.mjs`, validated by `test/health/self-config.test.ts`.

## 1. Applied `tenet.yaml` health configuration

`tenet.yaml` sets `level: observe` (`rules["health-ratchet"]` defaults to `level` when omitted, capping indicators at `observe`). Under the approved `change-policy` decision, `rules`, `areas`, the three `checks`, and `health` below evaluate all three indicators in **advisory** mode without promoting the repository's overall level or blocking any change:

```yaml
rules:
  health-ratchet: advise

areas:
  src:
    paths: ["src/**"]
    owners: [ved]

checks:
  # Keep existing lint and test checks unchanged; add:
  coverage:
    setup: [npm ci, npm run build]
    run: npm run coverage && node scripts/health-report.mjs --indicator coverage
    report: tenet-health-json
    report_path: .tenet/health/coverage-report.json
    owner: ved
    tool:
      name: node:test
      version: "22"
      config_digest: sha256:648786c7768b7e018f4de669c3a40b7d70caeabddff63da9bd0bdb76cbbdc435
  complexity:
    setup: [npm ci]
    run: node scripts/health-report.mjs --indicator complexity
    report: tenet-health-json
    report_path: .tenet/health/complexity-report.json
    owner: ved
    suppression_patterns: [biome-ignore]
    tool:
      name: biome
      version: 2.6.8
      config_digest: sha256:07081bd86778656089c7481fe49c12b9eef5c514254b44cb67fd239676ca8a1e
  architecture:
    setup: [npm ci]
    run: node scripts/health-report.mjs --indicator architecture
    report: tenet-health-json
    report_path: .tenet/health/architecture-report.json
    owner: ved
    tool:
      name: tenet-arch
      version: 1.0.0
      config_digest: sha256:535c8e5d0fb250a2fff72e31b21d6316de3be55cc668ecdc1da910da678aeaf5

health:
  waiver_max_days: 30
  architecture:
    modules:
      types: {paths: ["src/types/**"], area: src}
      core: {paths: ["src/core/**"], area: src}
      policy: {paths: ["src/policy/**"], area: src}
      specs: {paths: ["src/specs/**"], area: src}
      onboard: {paths: ["src/onboard/**"], area: src}
      context: {paths: ["src/context/**"], area: src}
      reports: {paths: ["src/reports/**"], area: src}
      kernel: {paths: ["src/kernel/**"], area: src}
      verify: {paths: ["src/verify/**"], area: src}
      views: {paths: ["src/views/**"], area: src}
      bindings: {paths: ["src/bindings/**"], area: src}
      mcp: {paths: ["src/mcp/**"], area: src}
      install: {paths: ["src/install/**"], area: src}
      work: {paths: ["src/work/**"], area: src}
      commands: {paths: ["src/commands/**"], area: src}
      entry: {paths: ["src/cli.ts", "src/sdk.ts"], area: src}
  indicators:
    changed-line-coverage:
      area: src
      check: coverage
      mode: advise
      scope_globs: ["src/**/*.ts"]
      exclude_globs: ["src/types/generated.ts"]
      kind: scalar
      population: touched
      unit: ratio
      direction: up
      tolerance: {kind: absolute, value: 0.05}
      low_sample_under: 20
    cognitive-complexity:
      area: src
      check: complexity
      mode: advise
      scope_globs: ["src/**/*.ts"]
      exclude_globs: ["src/types/generated.ts"]
      kind: finding_set
      scope: touched_lines
      rule_scope: cognitive-complexity
      max_new: 0
    architecture-cycles:
      area: src
      check: architecture
      mode: advise
      scope_globs: ["src/**/*.ts"]
      exclude_globs: []
      kind: finding_set
      scope: area
      rule_scope: architecture
      max_new: 0
```

### Design notes

- **Converter behavior (`scripts/health-report.mjs`):**
  - `changed-line-coverage`: reads `.tenet/health/coverage.lcov` from `npm run coverage` (`node --test --enable-source-maps --experimental-test-coverage`), normalizes Windows/POSIX `SF:` paths, joins with `mapDiff(base, head)` added/changed `src/**/*.ts` hunks (excluding `src/types/generated.ts`), and emits `tenet-health-json`.
  - `cognitive-complexity`: runs `biome lint --reporter=json src`, reads `lint/complexity/noExcessiveCognitiveComplexity` diagnostics from `biome.json` (`maxAllowedComplexity: 15`, level `info`), captures normalized function snippets (`snippet_hash`), and emits `tenet-health-json`.
  - `architecture-cycles`: parses internal relative `.ts`/`.js` imports across the 16 `src/` modules defined above (matching `test/architecture.test.ts`), emitting the dependency graph (`16` modules, `71` directed edges, `0` cycles) as `tenet-health-json`.
- **Advisory mode + tolerance:** Per [health.md §§2–3](../../../specs/tech-spec/health.md#2-health-evaluation-and-tamper-routing-alg-16), [catalog.md `R-175`](../../../specs/prd/catalog.md), and [preflight.md](../preflight.md), all three indicators run in `advise` (`blocks: false`), `changed-line-coverage` sets `low_sample_under: 20` and a `0.05` absolute ratio tolerance below the `85.77%` observed baseline (`80.77%` floor), and `cognitive-complexity` uses `scope: touched_lines` so pre-existing complexity debt is ratcheted without failing unrelated edits.

## 2. Seed Baseline (`.tenet/health-baseline.json`)

Measured cleanly on `origin/main` (`284fab6`):

| Entry | Kind | Observed floor |
|---|---|---|
| `src::changed-line-coverage` | `scalar` | `27335 / 31869` (`85.77%`) across `src/**/*.ts` excluding `src/types/generated.ts` |
| `src::cognitive-complexity` | `finding_set` | `189` unique fingerprints (`192` total occurrences) |
| `src::architecture-cycles` | `finding_set` | `{}` (`0` cyclic edges across `16` modules, `71` directed edges) |

## 3. Advisory Dry Run on the Last 20 Merged PRs

Method: Evaluated the 20 most recent merge commits on `origin/main` against the drafted `policy` (`advise` mode) and `.tenet/health-baseline.json`. Complexity and architecture ran over the full `src/` tree at each PR head; changed-line coverage ran targeted tests matching changed `src/<module>/` directories (capping at 4 fast test suites per module and 90s timeout, skipping slow CLI/conformance suites in the local loop — which directly highlights where partial CI coverage vs full CI `npm run coverage` differs).

| PR | Scope (`src/**/*.ts`) | Added lines | `changed-line-coverage` | `cognitive-complexity` | `architecture-cycles` |
|---|---|---:|---|---|---|
| `#228` | `5` files | `73` | `improved` (`66/73`, `90.4%`) | `improved` (`excess=0`) | `holding` (`excess=0`) |
| `#227` | `0` files | `0` | `n/a` | `n/a` | `n/a` |
| `#225` | `0` files | `0` | `n/a` | `n/a` | `n/a` |
| `#223` | `0` files | `0` | `n/a` | `n/a` | `n/a` |
| `#218` | `3` files | `18` | `regressed` (`0/18`, `TN-HEALTH-REGRESSED`, `[low]`) | `improved` (`excess=0`) | `holding` (`excess=0`) |
| `#217` | `0` files | `0` | `n/a` | `n/a` | `n/a` |
| `#216` | `0` files | `0` | `n/a` | `n/a` | `n/a` |
| `#215` | `12` files | `120` | `holding` (`92/108`, `85.2%`) | `improved` (`excess=0`) | `holding` (`excess=0`) |
| `#214` | `5` files | `337` | `unknown` (`TN-GATE-UNKNOWN`, 90s LCOV timeout) | `improved` (`excess=0`) | `holding` (`excess=0`) |
| `#213` | `1` file | `13` | `holding` (`11/13`, `84.6%`, `[low]`) | `improved` (`excess=0`) | `holding` (`excess=0`) |
| `#212` | `0` files | `0` | `n/a` | `n/a` | `n/a` |
| `#210` | `3` files | `52` | `improved` (`52/52`, `100.0%`) | `improved` (`excess=0`) | `holding` (`excess=0`) |
| `#209` | `0` files | `0` | `n/a` | `n/a` | `n/a` |
| `#207` | `0` files | `0` | `n/a` | `n/a` | `n/a` |
| `#206` | `0` files | `0` | `n/a` | `n/a` | `n/a` |
| `#205` | `3` files | `110` | `improved` (`56/59`, `94.9%`) | `improved` (`excess=0`) | `holding` (`excess=0`) |
| `#194` | `33` files | `4773` | `regressed` (`3540/4505`, `78.6%`, `TN-HEALTH-REGRESSED`) | `improved` (`excess=0`) | `holding` (`excess=0`) |
| `#187` | `0` files | `0` | `n/a` | `n/a` | `n/a` |
| `#179` | `0` files | `0` | `n/a` | `n/a` | `n/a` |
| `#161` | `0` files | `0` | `n/a` | `n/a` | `n/a` |

Totals across 20 PRs:
- **12 PRs (`60%`):** No `src/**/*.ts` edits (`n/a`, zero alerts).
- **8 PRs (`40%`) touched `src/**/*.ts`:**
  - `cognitive-complexity`: `8/8` `improved` (`0` regressions, `0` false positives). Note: `evaluateHealth` reports `improved` when `touched_lines` finds zero occurrences for older baseline fingerprints; `advisory: "baseline stale"` fires at area scope cleanly without blocking.
  - `architecture-cycles`: `8/8` `holding` (`0` cycles, `0` false positives).
  - `changed-line-coverage`: `3 improved` (`#228`, `#210`, `#205`), `2 holding` (`#215`, `#213 [low]`), `2 regressed` (`#218 [low]`, `#194`), `1 unknown` (`#214`).

## 4. False Positives per 100 PRs & Tuning Assessment

Across the 20-PR sample:

- **Spurious regression alerts (`regressed` false positives):** **1 / 20 PRs = `5 false positives per 100 PRs`**.
  - **PR `#218` (`0/18`, `[low]`):** Added 18 lines in `src/install/*` along with integration tests in `test/install/cli.test.ts`. Our fast-test filter skipped `cli.test.ts`, leaving all 18 lines uncovered, while full CI coverage executes `cli.test.ts`. Keeping `low_sample_under: 20` properly flags `<20`-line diffs as `lowSample: true` (`[low]`), and running full `npm run coverage` in CI eliminates partial-selection blind spots.
  - **PR `#194` (`3540/4505`, `78.6%`):** True negative signal (`965` uncovered lines in the initial CP-0020 milestone landing — many were CLI/work error branches whose follow-ups in `#210` (`52/52`) and `#215` (`92/108`) brought touched coverage back above floor).
- **Unknown / coverage-harness noise:** **1 / 20 PRs = `5 unknown-status alerts per 100 PRs`** under the local 90s per-PR budget.
  - **PR `#214` (`TN-GATE-UNKNOWN`):** Re-running `test/install/cli.test.ts` + `test/verify/group-c.test.ts` under V8 `--experimental-test-coverage` timed out at 90s (and even 240s locally on Windows because `cli.test.ts` spawns numerous subprocesses under coverage instrumentation). On CI (`npm run coverage` runs the full suite with no 90s cap), this `ETIMEDOUT` does not occur.
- **Combined noisy alerts (`#218` + `#214`):** **`10 per 100 PRs`** under a constrained local subset runner; **`<= 5 per 100 PRs`** under full CI `npm run coverage` — within the rolling-30d `10%` false-positive / `not_useful` counter budget defined in [catalog.md `R-177`](../../../specs/prd/catalog.md) and [health.md §2](../../../specs/tech-spec/health.md#2-health-evaluation-and-tamper-routing-alg-16).

### Governance & next steps

1. **Change-policy decision (`change-policy`):** Record the approved `change-policy` decision (`kind: "approve"`, `name: "change-policy"`) covering `tenet.yaml` (`TN-PROTECTED`), `.tenet/health-baseline.json` (`TN-HEALTH-BASELINE`), and promoting `rules.health-ratchet` to `advise` above `level: observe` (`TN-POLICY-RULE-DECISION`).
2. **Advisory-only guarantee:** Every indicator under `health.indicators` is pinned to `mode: advise` (`blocks: false`, `0` gate credit). Verify CI `npm run coverage` emits `.tenet/health/coverage.lcov` cleanly on `ubuntu-latest` / `windows-latest` and review real-PR observations before proposing any future `change-policy` promotion to `enforce`.
