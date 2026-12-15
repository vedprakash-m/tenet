# CP-0038 preflight

Basis: `origin/main` at `392f722`, the
[0.1.x plan row](../../specs/plan/0.1.x.md), and CP-0020's
[R2-D13](../CP-0020-host-bindings/decisions-proposed.md#r2-d13-next-and-record---run).
CP-0038 extends assignment context and run records. It must not turn CP-0020's
assignment digest or run-idempotency key into an opaque host-specific payload.

## What CP-0020 already covers

| Area | CP-0020 coverage | Boundary for CP-0038 |
|---|---|---|
| Assignment binding | `assign` resolves a station step, hashes each selected input, records card and input digests, scopes allowed paths, sets a token budget and deadline, and writes a canonical attempt receipt. The assignment and its digest are verified before `result`. | CP-0038 can attach scoped rules as additional assignment inputs or explicit refs, but the assignment digest must continue to cover every rule that affected the attempt. See [`step-assignment.json`](../../../kit/schemas/step-assignment.json) and [work assignment logic](../../../src/work/assignments.ts). |
| Path confinement | Allowed paths come from the definition plus the packet folder, and result output refs are confined before use. | Scoped-rule matching must use the same slash-delimited, case-aware path model and must not broaden the result's write fence. |
| Run events | `record --run` accepts typed `run.started`, `run.steered` and `run.ended` requests, bounds identifiers and metadata, refuses transcripts, deduplicates on `(work, run_id, type, seq)` and stores quick-work events locally. | CP-0038 can extend those fixed request keys, but must preserve retry behavior, quick-work locality and governed refusal before a write. |
| Steering | CP-0020 validates a bounded `recovery_action` on `run.steered` and records the event. | It does not bind steering to a prior assignment, session, attempt, card, actor or parent subrun. CP-0038 owns that lifecycle. |
| Subruns | `run.ended` accepts at most 64 subrun summaries, each with step, positive attempt and assignment digest. | CP-0038 must define parent/child identity and how a session or preview link belongs to an individual summary rather than to all runs. |
| Projections | `next` returns card evaluation, tested revision, run identity, attempt and locator; MCP returns the same object. | Session and preview links are not projected today. CP-0038 needs a redacted, stable representation for CLI, MCP and board consumers. |

## Gaps CP-0038 must settle

1. **Scoped-rule format.** Name the discoverable file pattern, selector syntax,
   owner, schema, inheritance, precedence and whether a rule file is a normal
   specification input or a separate pinned policy object. R-157 says only
   "directory-scoped rule files attached to assignments whose paths match."
2. **Matching.** Define repository-relative normalization, glob syntax, case
   sensitivity, directory boundary, symlink and rename behavior. A rule must
   attach exactly once and only when one of the assignment's declared paths
   matches.
3. **Assignment representation.** Decide whether each attached rule is a normal
   hashed input, a top-level `scoped_rules` list, or both. Include rule path,
   digest, trust, matching path evidence and owner. Exclude nonmatching files
   so unrelated rule edits do not invalidate an attempt.
4. **Steering causal chain.** Bind `run.steered` to `run_id`, sequence, current
   assignment digest, attempt, actor and the preceding event. Define allowed
   steering actions, whether a steer changes assignment bytes, and which
   actions require a fresh lease or a fresh assignment.
5. **Links.** Define exact URL and identifier formats for `session_url` and
   `preview_url`, allowed schemes and hosts, redaction, retention and whether
   hashes must bind the linked page. A link is navigation evidence, not proof
   that the linked session completed.
6. **Subrun identity.** CP-0020's summary has no session ID or parent/child link.
   Add one canonical parent run plus child session relation without weakening
   the 64-entry cap or the step/attempt/digest binding.
7. **Replay and views.** State how missing, duplicated, stale, withdrawn and
   inaccessible links affect replay. Status, next, inspect, MCP and board must
   agree on null, unavailable and present states rather than inferring them.

## Risks

- A rule discovered by ambient directory traversal can bypass the assignment's
  declared input and digest boundary.
- A broad selector can apply privileged guidance to paths outside the
  assignment, while a prefix match can miss the intended nested directory.
- Attaching a project's full rule set makes every rule change stale every
  assignment and creates an unnecessary retry storm.
- Session URLs can expose bearer tokens or private host detail; CP-0038 needs
  an allow-list and a no-secret diagnostic.
- A `run.steered` event without assignment and sequence binding can redirect a
  replaced attempt and still appear current in replay.
- A preview link can be mistaken for verification evidence even though no
  digest or acceptance claim is attached.
- Different views can disagree if one reads the latest session link while
  another reads the historical event link at the tested revision.

## Preflight outcome

CP-0020 supplies the durable assignment and run envelopes. CP-0038 should
extend those envelopes, not create a parallel store. Proving should cover one
matching and one nonmatching scoped rule, sibling and parent scopes, a rename,
a stale-rule hash, a replacement attempt, bounded subruns, a redacted link, a
steer tied to the wrong assignment, and replay at a pinned as-of revision. The
smallest proving fact is the plan row's promise: a scoped rule reaches only
its assignment.

