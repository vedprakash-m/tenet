# Pilot metrics

`scripts/pilot-metrics.mjs` reads the committed `board/board.json` from a
project's records ref and prints the V-H1 measurement subset as JSON:

```sh
node scripts/pilot-metrics.mjs --cwd /path/to/project
npm run metrics:pilot -- --cwd /path/to/project
```

The records ref defaults to `refs/tenet/records`. Override it with
`--records-ref <ref>`. By default the as-of time is the records commit's
timestamp; pass `--as-of <ISO-8601>` for a fixed reproduction. The script never
fetches, checks out, or writes.

The script consumes only existing board records:

- `work_outcomes` and legacy `verified_outcomes` for V-H1 and V-M3;
- `decisions` and `cp0049_decisions` for V-M6; and
- outcome `autonomy` or standard attribution for V-M9.

It applies the board contract's UTC 30-day window (or `flow_window_days`), first
verification per work, nearest-rank median and p85, and the board's attribution
definition. Lead time is reported overall and by lane. V-M6 reports accepted
human decisions per verified change and decision wait; V-M9 is omitted from a
sample only when autonomy evidence is unavailable. Every metric includes its
sample size.

See `tenet/vision.md`, `tenet/specs/tech-spec.md` §8, and
`tenet/specs/tech-spec/contracts.md` §5 for the definitions.

## Announcement gate

`npm run report:announcement -- --ref origin/main` reads merged PRs from
first-parent Git history and compares them to the same records reducer. It
reports careful and quick changes separately and names the missing kernel
evidence for each PR. It never fetches or writes. Use `--records-ref <ref>` to
read a published records ref and `--as-of <ISO-8601>` for reproducible output.
When no records ref exists, every PR is reported as missing its outcome and
claims rather than inferred from merge or CI status.
