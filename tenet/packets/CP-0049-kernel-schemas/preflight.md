---
packet: CP-0049
version: 1
---
# CP-0049 preflight · Schema, migration and fixture map

Sources checked on 2026-11-28: `origin/main` at `3d4d1aa`, [Part B #98](https://github.com/vedprakash-m/tenet/pull/98) at `a85cb6c` for contracts §§1, 11, 13–14 and messages §3, [independent cases #93](https://github.com/vedprakash-m/tenet/pull/93) at `94f8e5f`, and `v0.1.2` for the released packet and finding schemas. CP-0049's plan section is identical on main and #98. Its Needs names CP-0052 and CP-0053 and the [CP-0069 blessing gate](../../ledger/L-0047-alpha1-blessing-scope.md). The current packet names CP-0069 in `blocked_by`.

## Schemas

All eleven files are under `kit/schemas/`, use Draft 2020-12, and have IDs ending in `/schemas/0.1/<name>.json`. The [CP-0049 contract](../../specs/plan/alpha.1.md#cp-0049) and [contracts §1](../../specs/tech-spec/contracts.md#1-files-and-identifiers) settle their names and IDs. Register referenced IDs before compiling validators. Retain `packet.json`, `tenet-yaml.json` and the onboarding `assignment.json`.

[TS §3](../../specs/tech-spec.md#3-the-seven-primitives) “Minimal valid records” supplies the six primitive minima. Its “Wire fields” paragraph supplies nested rules. Fixed-shape objects reject unknown keys other than `^x-` extensions. Omitted optional facts stay unknown. Read wire timestamps as UTC RFC 3339 with seconds and digests as full and algorithm-tagged. Use [contracts §11](../../specs/tech-spec/contracts.md#11-determinism) for canonical serialization. The table groups fields when they come from the same source sentence or table row.

| Schema | Required fields and source |
|---|---|
| `subject.json` | `kind, digest` · TS §3 minimum and wire paragraph. `kind` is a nonempty name. `base` is optional and, like `digest`, tagged. The Subject row gives the known kinds and the `git-tree` meaning. |
| `actor.json` | `id, kind` · TS §3 minimum. The Actor row gives `person, agent, service`. Supplied keys have `public_key, added` and optional revocation time. Roles and chain elements are IDs per the wire paragraph. |
| `claim.json` | `id, type, selector` · TS §3 minimum. The Claim row marks the selector keys `station, lane, work_type, paths, areas` optional. The wire paragraph gives pass-rule alternatives `binary`, `{rule, tolerance}`, and `{rate, runs}` if present. |
| `evidence.json` | `subject, claims, method, result, producer` · TS §3 minimum. The Evidence row and wire paragraph give result values, `producer.source: ci\|local`, case counters `expected, executed, passed, skipped`, strength axes `provenance, independence`, and supplied run identity `run, attempt`. The minimum producer is `{source}` in p01. See the payload table below. |
| `decision.json` | `kind, subject, target, actor, proof` · TS §3 minimum. The Decision row gives `approve, waive, choose, delegate, resolve`. The wire paragraph specifies `proof.strength, proof.via, proof.policy_revision` and actor/target IDs. [Kernel §3](../../specs/tech-spec/kernel.md#3-decision-requests-and-proof) adds specific decision record fields and request/proof semantics. See Q3 for the schema surface. |
| `event.json` | `id, prev, type, work` · TS §3 minimum. The Event row sets the ULID and predecessor rules. Supplied `data` is a JSON object per the wire paragraph. [Kernel §1](../../specs/tech-spec/kernel.md#1-state-reduction-and-replay) defines state affected by each event family. [Kernel §2](../../specs/tech-spec/kernel.md#2-evaluation-inputs-and-evidence) governs evidence eligibility and legacy proof reading, separate from schema acceptance. |
| `work.json` | Imported shape in CP-0049 *Exports*: `schema_version: 1, id, title, type, lane, priority, due, levels, serves, implements, milestone, source, blocked_by, unblocks, candidate, appetite, spent, owner_role, claimed_by, x-legacy-packet`. *Behavior* requires the source snapshot on migration. TS §3's work-item sentence instead describes native identity as alias, ULID, title, type, work type, optional parent campaign, and created. Contracts §1 settles the identifier format. The common required set and treatment of absent imported fields are open (Q1). |
| `criteria.json` | `schema_version: 1, work, implements, acceptance`, and per acceptance item `id, text, class, methods, pass_rule, test_ids` · CP-0049 *Exports* and [round 10 Q5](escalations/answers-r10.md). `implements, methods, test_ids` are string arrays. See Q4 for the pass-rule encoding. |
| `step-assignment.json` | `work, station, step, attempt, card, inputs, allowed_paths, budget_tokens, deadline`, and per input `name, source, trust, hash` · [Agents §5](../../specs/tech-spec/agents.md#5-loops), “Assignment”. |
| `step-result.json` | `work, step, attempt, assignment_digest, outputs, proposed_events` · Agents §5, “Result”. `evidence` is optional. Outputs and evidence references are string lists and proposed events validate against `event.json`. |
| `loop.json` | `loop, kind, applies, limits, steps`, with `applies.station, applies.lanes, limits.rounds` · [contracts §14](../../specs/tech-spec/contracts.md#14-loops) and Agents §5. A supplied `limits.steps` is a positive integer. The consumer uses 20 if omitted. Each step needs `id, kind` and the variant fields below. |

Loop variant fields come from the Agents §5 step table and contracts §14: agent `card, inputs, outputs` (optional `tools, lanes`), script `run`, human gate `decision, options` (each option needs `option, goto`), set `set, then`, and route `on` with all of `advance, refuse, human-gate`. A route target is a string or requires `if, goto, else`. Both worked loops exercise this structure. Target existence, backward fix targets, increasing counters, and the first `stop` option are listed under `check --pack`.

[Evidence §1](../../specs/tech-spec/evidence.md#1-evidence-payloads) supplies the payload rows below. Validate the matching `$defs` shape when both `kind` and `payload` are supplied. The payload alone grants no evaluator eligibility.

| Kind | Fields in the source row |
|---|---|
| `check` | Report digest, log hash, fix hints with `rule_id, path, hint`. p02 spells these `report_digest, log_hash, fix_hints`. |
| `measurement` | `metric, value, threshold, direction, samples, baseline_value, rule, scope, confidence`. The row marks `scope_digest, complete, tool, tool_version, config_digest, missing_metadata, quarantined` optional and describes mutation counts. |
| `attestation` | Artifact hashes. p11 uses `artifacts` entries with `kind, path, digest`. |
| `observation` | Outcome status, scope, window, and trust observations. p11 uses `status, scope, window`. |
| `review` | `round, judge, model_family, status, findings, invalid, resolved, requires_human`. Finding entries have `id, origin`. Located entries also need `location` as repo-relative `path:line` or `path:start-end`. `substantiated` is optional. Unlocated entries go in `invalid` and make the review incomplete. |
| `proof` | `prover, version, theorem_hash, obligations, audit`; the audit has `escape_hatches, axioms_used, axioms_allowed, unsafe_added`. |
| `simulation` | `seed, fault_profile, steps, properties, replay`; optional `twin`. |
| `differential` | `reference, generator, cases, divergences`. |

## Migration inventory

A read-only Node script enumerated tracked `tenet/packets/*/packet.yaml` at `3d4d1aa` with `git ls-tree`, parsed each blob with `yaml`, and grouped each history row by sorted keys, index-zero versus later, and `to`. It compared targets with the released `packet.json` station and holding-status enums. There are **70 packets, 210 rows, and four distinct key sets**. Every packet has history, and all row values are strings, including all 210 minute-only UTC timestamps. The positional split matters because one key set produces two different event types.

| Keys | Position | Count | Targets | Event |
|---|---|---:|---|---|
| `at, by, reason, to` | Index 0 | 70 | `intake` 70 | `work.created`, empty `prev` |
| `at, by, from, to` | Later | 66 | `triage` 65, `commit` 1 | `work.moved` |
| `at, by, from, lane, to` | Later | 8 | `shape` 8 | `work.moved`, preserve lane |
| `at, by, from, reason, to` | Later | 6 | `build` 5, `triage` 1 | `work.moved`, preserve reason |
| `at, by, reason, to` | Later | 60 | `parked` 57, `active` 1, `blocked` 1, `waiting-owner` 1 | `work.status` |

**Uncovered history-row shapes:** none. The four key-set totals are 130, 66, 8 and 6. Separately, five whole packets (CP-0066 through CP-0070) fail the released packet schema. All five have `lane: standard`, two have `status: in_progress` and three have `status: ready`. Three use `type: fix`, four use a string `candidate`, and four have `priority: high`. This is an import boundary question even though their history rows map (Q2).

For each accepted packet preserve the parsed source as `work.x-legacy-packet`, including top-level stage, status, endpoint and extensions. Keep the original row as `x-legacy-entry` on each emitted event. Link each event to the prior emitted event. Preserve duplicate rows and original indices. The timestamp portion of the imported ULID is 48-bit UTC epoch milliseconds and its suffix is the first 10 SHA-256 bytes of UTF-8 RFC 8785 `{work: old.id, index, entry}`, encoded as specified in CP-0049. Normalize the emitted minute-only timestamp to seconds and hash the untouched row. All eight p07–p09 ULIDs independently matched that formula. Replay uses ancestry for equal times, and the snapshot supplies observed facts without granting authority.

Invalid identity, missing history, or an invalid first row returns no work and no events, with known findings. Invalid later fields get one `TN-SCHEMA` each in JSON Pointer order and the row is skipped. Use the released strict `finding.json` fields `code, severity, rule, file, line, message, fix`, with both message and fix naming the pointer per CP-0049 *Edge cases* and [messages §§2–3](../../specs/tech-spec/messages.md#3-alpha1-message-templates). [Contracts §13](../../specs/tech-spec/contracts.md#13-error-codes) gives structural exit 1.

## Fixture map

The base layout is `test/schemas/kernel/<schema>/{minimal,full,unknown-key,missing-required,invalid-value}` and `test/schemas/kernel/migration/`. The map uses [#93's 19 independent cases](https://github.com/vedprakash-m/tenet/tree/94f8e5f5b7fd07afaff5c4c8df18218d6f5c5851/pkg/conformance/kernel-schemas). Local coverage fills out the matrix where an independent case exercises only one schema or variant.

| Independent case | Local fixture |
|---|---|
| p01-minimal-seven-primitives | `{subject,actor,claim,evidence,decision,event}/minimal`. Policy remains outside the new schemas. |
| p02-full-records-and-evidence-payloads | `{subject,actor,claim,evidence,decision,event}/full`, with check, measurement and located review payloads. |
| p03-agents-md-define-loop | `loop/full`, worked define loop. |
| p04-agents-md-build-loop | `loop/full`, worked build loop. |
| p05-fix-loop-assignment-result-criteria | `{loop,step-assignment,step-result,criteria}/full`, fix loop and round counter. |
| p06-reserved-evidence-kinds | `evidence/full`, proof, simulation and differential data. |
| p07-migrate-legacy-packet | `migration/legacy` and `work/full`, legacy IDs and standard lane. |
| p08-migrate-idempotent-repeat | `migration/repeat`, canonical byte equality. |
| p09-migrate-duplicate-history | `migration/duplicate-history`, original index and ancestry. |
| p10-extension-keys | `{subject,actor,claim,event}/full`, root and nested extensions. |
| p11-attestation-and-observation-payloads | `evidence/full`, attestation artifacts and observation window. |
| p12-incomplete-review-and-invalid-findings | `evidence/full`, incomplete review retaining unlocated entries. |
| n01-unknown-key-rejected | `subject/unknown-key`. |
| n02-incomplete-claim-rejected | `claim/missing-required`, missing selector. |
| n03-bad-timestamp-and-short-hash | `{subject,event}/invalid-value`, short hash and non-UTC time. |
| n04-incomplete-review-payload | `evidence/invalid-value`, complete review with unlocated retained finding. |
| n05-loop-invalid-route-and-step | `loop/missing-required`, route lacks `human-gate`. |
| n06-migrate-malformed-legacy-packet | `migration/malformed`, invalid ID and initial time. Add separate local coverage for missing history, calendar validity, noncanonicalizable rows, and an invalid later row followed by a valid row. |
| n07-loop-steps-default-and-step-variants | `loop/minimal`, omitted cap and effective 20. `loop/missing-required` for script, gate and conditional route, plus the counter decrease check in the layer the Owner confirms (Q6). |
| Current repository inventory | `migration/all-current-packets` validates both migrations and compares canonical bytes. This is a local corpus, with no single independent case equivalent. |

## Owner questions

The original questions are preserved below. The settled answers are recorded in [L-0049](../../ledger/L-0049-alpha1-build-answers.md) and the [CP-0049 build contract](../../specs/plan/alpha.1.md#cp-0049).

1. **Q1 · Answered.** **Work schema and missing fields.** What is the minimum native `work.json` shape, and how does it coexist with the imported shape? For legacy fields missing in source, should migration omit them, or emit the explicit nulls and empty arrays in p08 and p09? CP-0049 says omitted optional facts stay unknown and only names the imported shape. It lists a snapshot absent from all three expected work records.
2. **Q2 · Answered.** **Legacy input boundary.** What validator or exact allowed legacy variants should apply to the five current packets that fail released `packet.json`? Specify which values survive in the imported top-level fields and which stay in the source snapshot. In particular, does `work.json` accept `type: fix`, `priority: high` and string candidates, and do `in_progress` and `ready` stay snapshot-only? The contract already explicitly preserves legacy `standard` and only defines holding-status events for history targets.
3. **Q3 · Answered.** **Decision and evidence nested wire shapes.** Which Kernel §3 decision record fields are accepted by strict `decision.json` (`proof.self_accepted` and the named bless record's `recorded` and `data` in particular)? For evidence, confirm the required nested producer and payload fields where the prose gives examples rather than a wire shape: exact check key names, required artifact fields, observation window and trust-observation shape, and measurement mutation-count keys. Do kind values outside the eight named evidence variants validate, and may an evidence payload appear without a kind?
4. **Q4 · Answered.** **Criteria pass rule and scalar constraints.** Is criteria's `pass_rule` the claim wire encoding (`"binary"` or a numeric-rule object) or the tagged object `{kind: "binary"}` shown in p05? What exact bounds and enums apply where the criteria and step record sentences only name a field, including `class`, assignment input `trust`, `attempt`, and `budget_tokens`?
5. **Q5 · Answered.** **Migration projection and diagnostics.** Where exactly does each event store `x-legacy-entry`, and which legacy row attributes are promoted into event `data` per variant? CP-0049 requires both snapshots, while p07–p09 omit both from their expected projections. Should the paired case update compare them? n06 also omits required `fix` and orders `/id` before `/history/0/at`. Confirm whether pointer ordering applies across packet and creation findings as well as within one invalid later row. Confirm whether the default diagnostic path and schema labels in n06 (`packet.yaml`, `legacy-packet`) are normative.
6. **Q6 · Answered.** **Loop validation boundary.** n07 expects a decrementing counter to fail `loop.json`, while contracts §14 and Agents §5 put increasing counters in `check --pack`. Is a negative literal a structural error too, and what is the supported counter update syntax? Also confirm whether absent `limits.rounds` validates, given Agents §5 names a default of five and contracts §14 requires `rounds`.
7. **Q7 · Answered.** **Case scope.** Should the CP-0049 contract's named proving set be extended from p01–p10/n01–n06 to include #93's p11, p12 and n07? This report maps all three. Also confirm whether p09's `skipped: ["define"]` is valid legacy input when the released station enum accepts `shape` and omits `define`.

## Build order

1. Once the Owner blesses the CP-0069 scope, resolve the open wire/fixture questions and have the independent case owner update any affected pins in a paired PR.
2. Register all eleven IDs, then define the shared scalar rules and primitive schemas. Add nested evidence variants, criteria and work, followed by assignment, result and loop. Generate the types and verify legacy registry names remain loadable.
3. Implement the migration entry point and published allow-list entry. Validate inputs, preserve snapshots, chain surviving events, and return strict findings with stable pointers and original row indices.
4. Exercise the local fixture matrix, both worked loops, and the independent cases by name. Migrate the tracked corpus twice, validate both results and compare canonical bytes. Run the contract's proving command on Linux, Windows and macOS.

```sh
npm test -- test/schemas/kernel
```
