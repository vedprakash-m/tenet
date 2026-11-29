---
tenet:
  spec: 1
  doc: tech-spec
  level: L2
  version: "0.12"
  owner: ved
sections:
  1-one-shape-for-every-release:
    state: draft
    digest: sha256:14464f2c93de70034530f25617492e3fd009c6282d5c42810e5ef94db569a8ec
    flags: []
---
## 1. One shape for every release

| Job | Runs | Holds | Does |
|---|---|---|---|
| **Test job** | change code | `contents: read`; at `verify`, no secrets or network | `tenet verify --run-checks` or `--bundle`; upload the bundle |
| **Recorder** | default branch; change as data | `contents: write`, `checks: write`, `pull-requests: read`, `actions: read` | `tenet verify --record`; validate, check policy and weakening, evaluate, post `Tenet`, write records |

| Capability | alpha.0 | alpha.1 | alpha.2 on, at `verify` |
|---|---|---|---|
| Where tests run | Tenet's test workflow, or a step in a project CI job that writes a report | same | Tenet's sealed test workflow only |
| What the recorder keeps | card; records ref: proof, rule outcomes | plus decisions, forge-state events, `board.json` | signed, on the evidence store |
| Decisions read | — | reviews and `/tenet` replies (`forge`) | signed (`signed`) |

**Observed in Spike B (L-0030):**
- `workflow_run` includes `pull_requests` for same-repo PRs; the recorder updates the head check run and writes records via plumbing.
- `pull_request_target: edited` re-evaluates from latest test bundles.
- `upload-artifact` accepts a dotfolder as `path` directly, skipping hidden files inside folders; `tenet-bundle/` avoids both.
- On GitHub Free, private repos cannot require checks (branch protection and rulesets refuse), making `merge requires status` `unavailable`.
- An account cannot approve its own pull request.

**Honest limits below `verify`:**
- PRs can alter test workflows, so blocking there is **detected** (cards flag workflow drift).
- The recorder token has full repo write access, so its records are labelled detected (DEC-49). At `verify`, the attest signature sets the boundary (§5).
