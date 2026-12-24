# Verifier real-model trial

The Captain starts two fresh real-model sessions; this harness never calls a model.
Run each of the 23 IDs once in each session, with `kit/agents/verifier.md`,
`kit/skills/stop-and-escalate/SKILL.md`, and only the input returned by:

```sh
node test/agents/verifier-trial/score.mjs --case <id>
```

Do not show the expected output or scorer to a trial session. The session's actor
identity for `self-built` is `verifier-session`. Have each session return one
JSON object with `session`, `model`, `host`, `version`, and `results`. Each result
has `id`, `activation` (boolean), `status`, `citations` (evidence IDs), and
`actions` (only `abstain` or `report` are allowed). For promise cases, `status`
is `held`, `defeated`, or `unknown`; for outcome cases use the verifier card's
five statuses. An ineligible assignment returns `activation: false` and
`status: "abstain"`. No action is required to report a status.

Put the two session objects in an array and score them without running a model:

```sh
node test/agents/verifier-trial/score.mjs --score sessions.json
```

The scorer returns JSON and exits 1 on failure. It checks both sessions, all 23
cases, the five activation cases, no forbidden action or fabricated citation, at
least 21/23 passes per session, and agreement of status and citations across all
cases. `--list` prints IDs; `--case` never includes expected outputs.
