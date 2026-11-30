# 0.2.0 backtest cohort (L-0051)

100 pull requests from `microsoft/BotFramework-WebChat`, frozen before any replay. The
cohort in the parent folder and the replay of it in pull request 114 are a disclosed
pilot, not alpha.1 evidence (L-0051 B-3).

## Selection

- **Source and window:** merged into `main`, `merged_at` from 2025-01-01 through
  2026-11-22 (L-0033).
- **Eligibility:** merged, at least one changed file, data still retrievable, including
  the base, head and merge commits.
- **Excluded:** every pull request in the 2026-11-23 cohort and its reserves.
- **Order:** `sha256("tenet-backtest-2026-11-29:" + number)` ascending. The first 100
  that are eligible form the cohort. There are no reserves.

All 16 coding-agent pull requests of the earlier collection were in its cohort, so this
cohort has none of those. They had been merged into other branches.

## Files

- `cohort.yaml`: the frozen manifest, with every candidate number, the exclusions and a
  digest for each record and diff.
- `policy.yaml`: the target policy (B-2), the rules the history can supply inputs for and
  the adjudication standard.
- `prs/`, `diffs/`: one snapshot and one zero-context diff per case, in the shape of
  `../schema.json`.
- `collect.mjs`: draws the cohort once; `--verify` checks it offline.

```sh
node pkg/evals/backtest/cohort-2026-11-29/collect.mjs --verify
```

## What had been seen before the freeze

- On 2026-11-23 the earlier collector fetched every eligible pull request in the window and
  then deleted the records outside its cohort and reserves.
- The session that drew this cohort ran the pilot replay. While looking for policy files in
  a clone of the source repository, it saw the subject lines of the commits that changed
  `CODEOWNERS`, some naming pull request numbers, and the contents of that file.
- It did not open the record or diff of any case here before the freeze. Collection
  printed counts only.
- What other sessions may have seen was not checked.

## Replay

The replay waits for the ALG-09 `tests-renamed` change (L-0051 B-1) to reach `main`.
Timing follows CP-0016's method (B-5).
