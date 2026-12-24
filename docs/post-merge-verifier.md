# Post-merge verifier (project-owned example)

The reference runner can check integrated outcome, observation and continuing-promise claims without a person assigning it. Copy [the example workflow](examples/tenet-post-merge.yml) to `.github/workflows/tenet-post-merge.yml` yourself. Tenet does not install it and no policy key turns it on. The copy is the opt-in.

Use **one persistent self-hosted runner**, labelled `tenet-verifier`, with one checkout and a separate durable state home. Provision an absolute directory outside the checkout, for example `/var/lib/tenet/post-merge/<repository>`, and set repository variable `TENET_POST_MERGE_HOME` to it. Put the project's untracked `runner.yaml` in that directory, not in the checkout. The runner refuses a missing state home or one inside the checkout, including a symlink back into it. The workflow serializes all triggers and the runner writes an exclusive durable receipt there before launch. An unclear launch waits; it never starts a second host. The hourly run calls `tenet-runner verify --pending`, so it revisits earlier commits whose recorder or observation window was unavailable, not just today's tip. Do not copy this example to ephemeral runners or multiple independent clones; they do not share that receipt.

The workflow has `contents: read` and `actions: read`, pinned actions, full history (`fetch-depth: 0`), checkout cleaning enabled and credential persistence disabled. It checks out the protected default branch for the project; `runner.yaml` is read from the external state home, not from a historical checkout. The runner makes its own detached worktree at the exact integration commit. The card is read-only, but a detached worktree is not an operating-system sandbox and credential filtering is not isolation. The host receives no repository write token, signing key or proposal credential. Supply only the host's own credentials in its environment. `TENET_POST_MERGE_HOST_TOKEN` is an optional host-only token mapped to `GH_TOKEN` for a host that needs it; it must not be a repository write token.

If a receipt says `claimed` but has no run ID, inspect the host and runner before retrying. Only remove that exact receipt if there is authoritative evidence that no host launched; otherwise leave it waiting.

The runner needs a locally available signed `work.integrated` receipt, its exact repository/default branch/commit/first parent/work/evaluation, and a matching proof card with the tested subject. The index is not proof. It may fetch only the existing records ref, as allowed by R-080; it does not fetch the evidence ref. Make `refs/tenet/evidence` available locally and supply `TENET_POST_MERGE_PUBLIC_KEY` as a path to the recorder's public Ed25519 verification key. If the recorder used an explicit key ID, also supply `TENET_POST_MERGE_KEY_ID`. Missing authority, trust key, proof or policy means `waiting-recorder`; a missing parent says to fetch full default-branch history; a side-branch ancestor is not a first-parent integration. An open window means `waiting-window`; an unavailable configured host means `waiting-host`; an unknown scope means `unknown-impact`. The runner abstains when the builder is the verifier or either identity is unknown. `TENET_POST_MERGE_ACTOR` may name the verifier's separate actor; otherwise the checkout's Git user name is used.

The default invocation writes a report under `<state-home>/reports/` and prints what to do next. It does not open a PR, write a recorder event or change a promise. Quick `pr-<n>` work is report-only. `--state-home <absolute-path>` is an alternative to `TENET_POST_MERGE_HOME`.

```sh
tenet-runner verify --merge <full-commit>
tenet-runner verify --pending
```

To propose a packet report, run a **separate trusted invocation after the host has ended**:

```sh
tenet-runner verify --merge <full-commit> --propose
```

`--propose` opens a draft PR containing only a report artifact; it never writes a recorder-consumable event. It needs the project's configured `git` and `gh`, push access to the work's report branch, and GitHub `contents: write` plus `pull-requests: write` (and the repository setting that permits the actor to create PRs). Do not grant those permissions to the host job. A person records an observation through the existing verifier path if it should affect a promise. The report alone never changes promise state.
