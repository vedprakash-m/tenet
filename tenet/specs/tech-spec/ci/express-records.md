---
tenet:
  spec: 1
  doc: tech-spec
  level: L2
  version: "0.12"
  owner: ved
sections:
  express-records:
    state: draft
    digest: null
    flags: []
---
## Express records

This page (CP-0025) is part of the records ref layout in [ci.md §4](../ci.md#4-records-ref).

- `express/<UTC day>.jsonl`, by the day the run started: one line for each granted pull request and head, with its areas. The daily count is of different pull requests per area. A file that is damaged, or cannot be read or written, refuses express for that day.
