---
tenet: {spec: 1, doc: tech-spec, level: L2, version: "0.1", owner: ved}
sections:
  _preamble: {state: draft, digest: sha256:437c50b1c325dc75159652cdf187218ba1bf5c0d25e0fb4121a538e23956301e, flags: []}
  1-state-reduction-and-replay: {state: draft, digest: sha256:3551299f7cf258b3140d1e8204532c6bad713c2ea53843b82515b85b0cbb3d30, flags: []}
  2-evaluation-inputs-and-evidence: {state: draft, digest: sha256:df0b02d396829a3f2ef6db289a88a9f6208e47e2fdca021c7839c638caa756ab, flags: []}
  3-decision-requests-and-proof: {state: draft, digest: sha256:76959447cd179f345b67891fd47013f86e2bf504f4fae26b1a65a172fc14941c, flags: []}
  4-alpha1-backtest: {state: draft, digest: sha256:44c4bd80fdb4409e0f317668a03919733d911fbf78819e3ce51408c60c6ad8d2, flags: []}
  5-merge-candidates-and-required-outcomes: {state: draft, digest: sha256:30fe23df8bde0d3b9a8385d70721fad1e366203c6229e1bad8aab3a42145e982, flags: []}
---
# Tenet technical specification: kernel contracts

> Level L2 · Draft for Owner approval · Budget: 6,000 tokens · Implements Part I. The bindings in CI and agents supply transport and execution.

## 1. State reduction and replay

Read the selected store revision in one batch. Reduce one work item at a time. Order eligible events by ancestry and break ties by ASCII event ID. Return `{state, justified_station, tentative_moves, conflicts, applied, held, findings}`.

- `state` is the effective work record or null without an unambiguous creation. `justified_station` is the last justified non-tentative station in the recorded history or null. Use the recorded move and gate checks for its justification.
- `tentative_moves` are `{event_id, station, time, deadline, status: "tentative"|"unjustified"}` in event ID order. At `asOf >= deadline` a tentative move becomes unjustified. Its deadline is `time + replay.pending_hours` (24 hours by default).
- `conflicts` groups active heads by conflict and sorts ID lists in ASCII order, `applied` lists IDs in replay order and `held` lists IDs in ASCII order. `findings` uses the strict finding shape, sorted by code then event ID. Open conflict heads are listed in `conflicts` and excluded from `applied`; a head is also listed in `held` if it and another head in the same conflict carry forge data and have the same event time.

Use the following outcomes with ALG-05.

| Input | Outcome |
|---|---|
| No unique valid creation | `TN-EV-NO-CREATE`. No effective work state. Keep reported facts and why state is unavailable. |
| One valid creation | Initialize the immutable work identity and starting station. Unrelated, incompatible creations require a resolution. |
| Identical canonical events with the same ID | Apply once. |
| Same ID with distinct content | Report `TN-EV-DUP`. Exclude all candidates for that ID and hold dependents. |
| Missing predecessor | Report `TN-EV-ORPHAN` as a warning, never a structural error. Hold it and its descendants until the predecessor is available (L-0043 OD-5). |
| Cycle or self-link | `TN-EV-CYCLE` for the cycle. Hold its descendants. Reduce independent valid history. |
| Predecessor belongs to a different work item | `TN-EV-CROSS-WORK`. Hold its descendants. |
| Comparable state events | Apply in causal order. Reduction never rejects a move for not being a legal edge: `tenet move` and the gate check legal edges (L-0043 OD-7). |
| Concurrent disjoint changes | Merge named fields, subject to ALG-05's closure rule. |
| Concurrent incompatible changes | Keep the prior effective value and competing heads visible. Refuse advancement until resolution. |
| Resolution missing a conflicting head in `prev` | `TN-EV-RESOLVE`. Hold the resolution and leave the conflict open. |
| Authorized resolution naming every conflicting head and the retained event | Apply the chosen change. The `resolve` event becomes the head (L-0043 OD-7). A later incompatible concurrent event reopens the conflict. |

| Event | State affected |
|---|---|
| `work.created` | Initialize identity. A later conflicting creation does not replace it. |
| `work.changed` | Only the named fields, tasks and dependencies. |
| `work.moved` | Station. A tentative move is a distinct observed fact through replay. |
| `work.status` | Holding status. |
| `work.closed` | Observed closure and computed endpoint. External closure gives no automatic verified endpoint. |
| `claim.stated` | Add, replace or retire the named claim under its authority. |
| `decision.*` | Record the request or answer. Only an eligible decision supplies authority or resolves a conflict. |
| `evidence.recorded`, `run.*`, `gate`, `lease.*` | Append observations. Lease strength depends on the actual atomic provider. |

Observations are not events and never enter replay. When a forge delivery contradicts an event with the same `at`, append it with the same `prev` as that event; replay lists both heads in `conflicts` and `held`, excludes them from `applied`, and keeps the prior state until a forge event with strictly later `at` names every head or an authorized resolution applies.

`work.integrated` is recorded once per default-branch commit observed by the recorder. Its version 1 data has `schema_version`, `repository`, `default_branch`, `integration_commit`, `first_parent_commit`, `prev_integration_commit`, `seq`, `integrated_at`, `first_observed_at`, `work_ids[]`, `evaluation_id`, `waiver_decision_ids[]` and `evidence_store_path`. The integration commit is the subject anchor. The first parent is read from that commit. The previous integration commit links the first-parent inventory. For a pull-request merge, `integrated_at` is the forge's recorded merge time after binding the reported merge commit to the observed default-branch integration. For other integrations it requires a trusted host observation that gives the integration time for the exact commit and branch. When the host cannot supply that time, keep the integration unknown. `first_observed_at` is the time of the first durably recorded trusted observation, retained unchanged on redelivery. It starts the receipt delivery grace period. Use the existing signed evidence store, with `evidence_store_path` pointing to the signed receipt. An exact duplicate is idempotent. A different immutable tuple for the same commit is a conflict. Replay holds missing or conflicting integration authority and never infers no-waiver status from a missing receipt.

The first reviewed integration anchor is selected by the Owner in an approved change-policy decision and stored in protected policy. The decision binds the repository, default branch, exact commit, sequence zero, and the reviewed health floor at that commit. The recorder verifies the decision and requires the anchor commit to appear on the default branch's first-parent history. Start inventory at the next first-parent commit. The anchor establishes a starting point only and grants no verification credit for earlier integrations. An unresolved waiver, integration gap or provenance conflict known at adoption must remain visible in verified replay or be resolved before activation. A later anchor requires another approved change-policy decision and follows the same rule. Until a reviewed anchor is available and valid, report integration readiness as unknown, explain why, and apply no integration-based admission hold.

The block is `health.integration_anchor` with `repository`, `default_branch`, `commit`, `sequence` (0), `health_floor` (`sha256:` of the health baseline file at `commit`) and `approval_pr`, the pull request whose approved change-policy decision covers this exact block.

Replay uses the recorded policy, evidence-store and trust snapshots, pack, evaluator revision and evaluation time, returning transitions `{event_id, type, status: "justified"|"pending-evidence"|"unjustified", reason?}` and `state.endpoint` (`checked|integrated|implemented-unverified|cancelled|superseded|null`). Preserve the rule and evidence or decision IDs for each claim. Replaying today means reproducing that historical decision. Re-evaluation against today's inputs is a separate operation. Tentative moves supply no advancement authority. At the pending deadline an unresolved tentative move becomes unjustified. An observation arriving later can support a new evaluation. Preserve and expose the historical view. Test cycles, cross-work edges, both duplicate cases, delayed parents, resolution permutations and independent state in a partial failure.

## 2. Evaluation inputs and evidence

Keep three identities distinct: the code or other subject, the evaluation input identity, and the immutable observation or run attempt. The evaluation names the repository, work, target revision, tested revision, acceptance basis, sorted relevant blessed requirement digests and target policy under contracts §1 and CI §3. An observation carries its receipt identity and check inputs. A retry supplies another observation, with independent provenance and result.

An evidence record may satisfy a claim only when the subject, claim, applicable requirement revision, acceptance basis, policy, pinned check and required input digests agree with the evaluation. Require an admitted method, complete passing cases where mapped, required strength on both axes, visibility in the evaluation snapshot, and an unexpired validity interval. A value is expired at its deadline. Treat missing required inputs as unknown and identify them. An old observation remains visible with its actual outcome. Under CI §3 a description edit may reuse an underlying test report only by mapping it to the new claim basis and evaluating it again. An older verdict or approval gives no authority for the new evaluation. Apply ALG-07 to every applicable row. Include the blocking reason when the lead finding is advisory.

Read legacy alpha.0 proof and rule records with a versioned reader. Preserve known values and leave absent facts unknown. Read compatibility is distinct from evidence eligibility. Keep writer-generated 0.1.0 and 0.1.1 golden receipts, pointers, rule observations and an unknown-version example (OD-3).

The R-009 and evaluator-trial YAML files supply fixture envelopes around the primitives. They pin evaluations, applicable claims, reports, decisions, observed modes and causal heads. Their synthetic IDs are opaque and their custom packs exercise kernel semantics independent of release schedules. The evaluator trial compares `{evaluations: [{id, verdict, disposition, next: {who, action, command}}]}` byte for byte after RFC 8785 serialization. The projection uses lower-case machine actions. `advance` has no actor. Missing or stale evidence yields `ci/wait-for-evidence`. Missing approval yields `owner/request-decision`. A failed check with rounds available yields `builder/revise`. An unresolved conflict yields `owner/resolve`. Fixture command fields are null because renderer commands are not part of the expected projection.

**Continuing promises (proposed, CP-0043).** A packet may list what must be preserved, with its proving cases. Closing the packet turns each item into a continuing promise only when the recorder's kept proof shows those cases passed. Only the verifier may report a later failure, escape, incident or audit against a promise, with its source and time; the recorder checks the report again after it is merged to the default branch, keeps it with the repository and the policy it was checked under, and a later change of policy does not remove it. On equal times the promise stays broken. Replacing or retiring a promise needs its owner's approval, and a replacement needs fresh passing evidence from a kept proof.

**Proposal, not approved (CP-0028 and CP-0043).** The project workflow may start a later promise check for an exact default-branch integration; no person assigns it. The runner needs trusted signed integration evidence binding repository, default branch, integration commit, first parent, work and evaluation; the records index alone is not proof. It resolves the tested subject and applicable policy from pinned snapshots; a separately tested revision needs an authoritative same-tree relation. An affected promise or merged evidence naming it may start a read-only verifier; unknown impact is reported and refuses a dependent gate. A report-only proposal carries no recorder-consumable event. A verifier may propose an observation; only an observation checked again by the recorder after it is merged to the default branch is admitted. The workflow and runner do not bypass that admission or the existing replacement and retirement authorities.

## 3. Decision requests and proof

**Work identity (TS §3).** A native work record requires `{schema_version: 1, alias, ulid, title, type, work_type, created}` and may carry `parent_campaign`. `type` uses the released `packet.json` type enum. `work_type` names a selected pack work type. Both require a value on native work.

Imported work additionally requires the read-only `x-legacy-packet` parsed snapshot. Its alias is `old.id`. `created` is the first history timestamp normalized to UTC whole seconds. Encode its unsigned 48-bit millisecond timestamp in 10 uppercase Crockford characters with two leading zero bits. Encode the first ten bytes of SHA-256 of the UTF-8 string `tenet:work:` followed by the exact alias as the 16-character uppercase Crockford suffix. For `CP-0049` at `2026-11-23T09:00:00Z` the ULID is `01M83T4CM0T565B590NMSSKTZD`.

Copy the legacy `type` to `type` if it is in the released enum and to `work_type` if it is in the supplied `workTypes`. Otherwise use null for the corresponding field. Only imported records allow these nulls. Copy observed native values of `lane, priority, due, levels, serves, implements, milestone, source, blocked_by, unblocks, candidate, appetite, spent, owner_role, claimed_by`. Omit missing values. Keep unsupported values in the snapshot, including `fix` when unsupported, `standard` lane, `high` priority and string candidates. Legacy stage, status, endpoint and extensions remain available from the snapshot. Emit `TN-MIG-LEGACY` only once per source pointer for a value rejected by the released `packet.json` or unrepresentable in native work (including `in_progress` and `ready`), with no warning for valid snapshot-only information such as superseded stage, status and endpoint or unpromoted history metadata (including the accepted legacy `define` skip). `TN-SCHEMA` diagnostics for invalid legacy packet imports use `legacy-packet` as the diagnostic label; the schema remains `packet.json`.

Persist the request and presentation before accepting an answer. Its identity is `sha256:` followed by the SHA-256 of the UTF-8 RFC 8785 serialization with domain `"tenet.decision.request.v1"` and repository, work, target, subject, decision kind, question, ordered `choices: [{id, label}]`, displayed evaluation, target policy revision, allowed actors sorted by ID and expiry. The selected choice binds that immutable request. Recompute authorization against its scope, proof minimum and permitted actor.

Render LF-terminated Markdown with heading `### Tenet decision · <work> · <decision_kind>`, a blank line, the question, choices as `- <id>. <label>` in their original order, and a blank line before the footer. The footer is “Reply `/tenet approve @<evaluation_id>` or `/tenet pick <n> @<evaluation_id>` (expires <expires_at>).”

Preserve the forge source ID, reviewed revision, creation time and observed content digest. The exact-redelivery key is forge source ID, request ID, evaluation ID and content digest. Exact redelivery returns the original result. Edits, dismissals, withdrawals and stale replies remain observations. A native review observation records `reviewed_commit`; when the answer is marked stale, it also records `reviewed_revision` with the same value. A native review can count only when the reviewed commit and one request or evaluation can be established at submission. An unqualified reply can count only if the binding establishes one eligible presented request at submission. Explicit evaluation references cannot transfer between requests. Ambiguity or a late reply prompts a fresh decision. Concurrent compatible duplicates are equivalent. Competing answers leave the request unresolved until an authorized decision resolves the conflict. A waiver needs the eligible claim, matching scope, authorized actor, reason, strength and unexpired time. Follow R-203 for self-waivers and CI §6 for reserved rights.

The exact decision findings are in messages §3. A reply expires at `created_at >= expires_at`. A signature from a revoked key is invalid at `signed_at >= key.revoked`. A below-verify owner self-acceptance uses `proof: {strength: "forge-verified", self_accepted: true, …}`. The decision schema accepts optional boolean `proof.self_accepted`.

Store `/tenet bless <doc>#<slug>` as `{kind: "approve", name: "bless-section", target: "<doc>#<slug>", recorded: "forge", data: {doc, section, blessed_digest, signer, commit_author}}` alongside the required decision fields. The decision schema accepts `name`, `recorded: "forge"` and the shown `data` fields on this approval. Store `/tenet not-useful <finding> <reason>` as an immutable `{kind: "not-useful", finding_id, reason, actor, evaluation_id, recorded_at}` observation.

### Person-present wire payload

CP-0046 supplies canonical fixtures and verifies capability. The assure-level activation remains in CP-0047 and depends on observed hardware-backed user presence. The signing input is the UTF-8 RFC 8785 serialization of this record under the `tenet-decision` namespace:

```text
{domain: "tenet.decision.person-present.v1", repository, work, request_id,
 evaluation_id, subject, policy_revision, decision_kind, choice_id,
 actor_id, challenge, expires_at}
```

The detached signature and key ID travel beside the signed bytes. Generate a fresh random challenge at the trusted issuer, persist it scoped to the actor and request, and consume it atomically with acceptance. Verify canonical fields and domain, repository as audience, scope, signature and key authority, observed user presence, expiry and challenge state. Exact redelivery returns the original result. A distinct reuse fails. An ordinary key signature does not establish user presence. The release proving records unobserved presence as unavailable.

## 4. Alpha.1 backtest

Freeze a manifest of 100 distinct historical pull requests; the 0.2.0 cohort is drawn under L-0051. Record repository, time window, inclusion and selection procedure, and freeze the target policy, before evaluating results. Pin the facts, policy and evaluation times. Use the recorded information available at each decision point. The independent adjudicator records whether the refusal was warranted under the applicable rule at that time and records a reason.

Keep manifest v1 (L-0048 Q-8). It uses `{schema_version: 1, frozen_at, cohort_size: 100, prs, summary}`. Each PR row uses `{repository, pr, head_sha, decided_at, policy_revision, rules_triggered, enforced_refused, independent_adjudication: {warranted, reason}, active_minutes, incomplete?}`. Its summary uses `{numerator, denominator, coverage, false_block_rate, total_active_minutes, mean_active_minutes_per_pr}`.

Count a PR once in the headline false-block total when any enforced refusal is independently found wrong. Record per-rule findings separately. A waiver or not-useful mark is an input for adjudication. A case with inadequate history is unassessable. Each manifest row must have an adjudication with a reason and explicit nonnegative active minutes. Mark a case without these inputs incomplete. Incomplete coverage (`coverage < 100` or any `incomplete: true`) fails validation with `TN-BACKTEST-INCOMPLETE` before claiming the 100-PR threshold. The result records the numerator, denominator, coverage and rule breakdown. Time active Tenet-specific human work, such as finding and correcting records, separately from ordinary review and waiting. Record the measurement protocol and sample distribution. Require fewer than two false blocks per 100 PRs and mean active Tenet time under two minutes per PR. Publish the duration for each trial including zero-active-work trials. The overhead metric is `mean_active_minutes_per_pr = total_active_minutes / 100` with complete timing coverage.

## 5. Merge candidates and required outcomes

For a merge-group event bind the candidate to repository, provider candidate identity, candidate revision, target revision and listed member work. Evaluate the exact candidate under the target policy and publish on the candidate revision. The original PR head does not establish the candidate's evidence. A superseded group remains in history without authority over its replacement. Missing, ambiguous or incomplete required observations hold a protected transition under CI §10. Keep read-only test execution, protected recording and signature claims distinct. Demonstrate required status on actual branch protection before declaring forge enforcement. Alpha.1 can record the merge-group observation under CI §3. Alpha.2 checks the exact candidate before publishing its required status. R-152 and CP-0035 cover the later merge-queue evidence capability. Resolve the delivery boundary with the Owner if integration treats them as the same commitment.
