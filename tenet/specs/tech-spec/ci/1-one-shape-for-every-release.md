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
    digest: sha256:9256c01e2eecf400a4d5729b6dfbedf067900bc73637fb7167de9fe2df7f7805
    flags: []
---
## 1. One shape for every release

| Job | Runs | Holds | Does |
|---|---|---|---|
| **Test job** | the change's code | `contents: read`; at `verify`, no secrets and network denied by default | `tenet verify --run-checks` runs setup and the checks the target's `tenet.yaml` names, or `tenet verify --bundle` collects reports the project's own CI job already wrote; uploads the bundle |
| **Recorder** | from the default branch; reads the change only as data | `contents: write`, `checks: write`, `issues: write` (only to post decision requests as comments), `pull-requests: read`, `actions: read` | `tenet verify --record`: validates the bundle, reads policy from the target, runs `tenet check`, weakening and ALG-14 on the tested commit's files, evaluates the rules, posts the check run `Tenet`, writes the records ref |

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
