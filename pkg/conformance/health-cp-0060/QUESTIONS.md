# CP-0060 Owner questions

1. What exact `durability-state.json` fields and unit of `uncertain_lines` are normative?
2. If `work.integrated` arrives late, does it replace the fallback Git committer time for the 30-day cutoff, and for which lineage fields?
3. How are delayed human-to-agent and agent-to-human attribution backfills resolved when one origin commit has conflicting records?
4. Is a 20,001-line changed path the exact oversize threshold, or should the threshold remain unbounded until the implementation defines it?
5. Does a rename plus rewrite count as one rewrite or as both rename and rewrite for the durability cohort?
6. Must full and incremental reducers emit byte-identical cohorts, and when must the 30-day and 60-day windows move relative to a late receipt?
7. When delayed `work.integrated` arrives, does it replace fallback Git committer time for all history windows?
8. Which origin record wins during a delayed human-to-agent attribution backfill?
9. How are rename-plus-rewrite lines paired across old and new paths?
10. How is a line from a run with more than 250 commits marked when lineage precision is not available?
