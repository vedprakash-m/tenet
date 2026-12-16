---
tenet: {spec: 1, doc: escalation, level: L2, version: "0.1", owner: ved}
sections:
  what-was-attempted: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  where-it-rubs: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  resolution: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
  completeness-checklist: {level: L2, state: draft, digest: null, blessed_digest: null, blessed_at_rev: null, applies_to: ["**"], flags: []}
---
# CP-0064 Owner decision memo

> CP-0064 · Stop signal is an unsettled supervision protocol · Lowest level that can decide is the Owner · **Needs Owner approval**

## What was attempted

Cross-checked the five open questions against the build contract and the health and CI requirements. Current health logic can validate declared report coverage, known modules and supplied edges. A producer that supplies the expected module list plus `complete: true` can still omit an edge. An existing signed evaluation proves its admitted facts and cannot supply telemetry that was never observed. [Open questions](open-questions.md) · [Build contract](../../../specs/plan/0.1.x.md#cp-0064--protected-runner-supervision--r-175-r-176) · [Health §§1–3 and 7](../../../specs/tech-spec/health.md) · [CI §§5 and 10](../../../specs/tech-spec/ci.md) · [R-175/R-176](../../../specs/prd/catalog.md) · [Current verifier](../../../../src/verify/health.ts)

## Where it rubs

### OQ-64-1 · Protected capabilities

- **A · Built-in verifier only.** Smallest trust boundary. External analyzers remain advisory and adoption is slower.
- **B · Built-in verifier plus explicitly verified adapters.** Accept only `built-in-verifier` or `adapter-verified` as labels initially. Resolve capability, adapter identity and permissions from protected target-side configuration. Launch the pinned executable directly, verify its bytes and configuration, and obtain telemetry from protected instrumentation. An adapter expands the trusted code and needs a review and a negative test before enrollment.
- **C · Admit producer-declared capability.** Lowest friction. A subject-controlled report can claim protection.

**Recommendation** · B. Require the same binding and audit tests for built-in and verified adapters. An unsupported host or adapter leaves coverage unproved. Optional observations may stay advisory and required enforcement follows OQ-64-4.

### OQ-64-2 · Receipt and signature placement

- **A · Protected canonical runner receipt inside admitted evaluation evidence.** Use schema v1, the CP-0046 canonical hash/envelope, and existing evidence store. Bind repository, run ID and attempt, tested/base commits, pinned check and report slot, shard when applicable, capability and producer identity, executable/config/report/expected-scope SHA-256s, ordered file identities with source digests, and ordered module or extractor unit observations. Sign the receipt facts or their canonical digest with the evaluation. The recorder must establish who observed the receipt before signing.
- **B · Separately signed runner receipt.** Allows independent verification before evaluation. Adds signer provisioning and a second receipt join that can fail or drift.
- **C · Unsigned mutable records entry.** Easier writes. The entry could be swapped after evaluation.

**Recommendation** · A. The unsigned intermediate is authoritative only through the protected observation and admission path. Carry the current workflow, run and attempt binding into the signed evaluation. Declare one pinned slot for non-matrix reports. Reject unknown fields or over-limit input according to the chosen schema and bundle limits. Keep the wire format and protected CI/health text proposed until approval. [Evidence store](../../../../src/verify/evidence.ts)

### OQ-64-3 · Silent edge omission

- **A · Independently observe extraction units and emitted edges.** Enumerate expected parser and edge-extraction units from pinned scope. Observe which units completed on which source bytes. Require per-module completion counts **and** a deterministic digest of canonical directed edges emitted by the protected extraction boundary. Compare that digest to the normalized report projection before graph evaluation. Equal counts cannot distinguish an omitted edge from a substituted one. Instrumentation here adds language/adapter work and depends on the protected extractor being trustworthy.
- **B · Compare two independently protected analyzers.** Stronger when implementations differ. Higher run cost and tool disagreements need a policy. Shared omissions can still pass.
- **C · Tenet independently reconstructs every language graph.** Limits adapter trust at the cost of a large tool-specific implementation outside this packet.

**Recommendation** · A, with B optional assurance. Keep counts for diagnosis and keep any third-party adapter without the necessary independent source, parser and edge telemetry advisory. Include an omitted cycle-closing edge and an equal-count edge substitution in proof. Define the normalization before accepting the digest.

### OQ-64-4 · Retry and failure semantics

- **A · Fail closed for applicable required enforcement.** Absent, stale, partial, unverifiable, swapped or conflicting evidence is `unknown` with reason `coverage_unverified`. Use existing `TN-GATE-UNKNOWN` for required gaps and propose exact registration or reuse for integrity mismatches before coding. Applicable enforce-required checks fail at verify/assure via CI §10 and earn no tightening credit. Optional advisory observations remain visible. An exact duplicate for the same canonical binding is idempotent, and a new attempt must supply its own matching receipt.
- **B · Fail every optional receipt gap.** Easy to reason about. It makes users install supervision before they can adopt advisory health.
- **C · Downgrade all evidence gaps to detection.** Improves availability but would allow required supervision to disappear while a required check passes.

**Recommendation** · A. Separate the gate outcome from an integrity diagnosis. An explicit protected analyzer failure gives no successful observation, and success from another attempt or slot cannot satisfy the failed required one. [CI §10](../../../specs/tech-spec/ci.md#10-outcomes)

### OQ-64-5 · Matrix and secondary slots

- **A · One admitted receipt per pinned `(check, shard_id, slot)` and exact execution identity.** Match the primary `report` and named secondary slots explicitly. A missing or swapped required slot makes its indicator unknown and can withhold required aggregate credit. Optional omissions may leave an aggregate complete only where CP-0061 independently proves coverage. More receipts increase evidence volume.
- **B · One check-level receipt for every shard.** Smaller payload. Can't attribute a completion or detect cross-slot swaps when shards differ.
- **C · Defer all supervision until matrix reduction settles.** Avoids integrating against provisional slots, but delays independently useful single-report supervision.

**Recommendation** · A. Start with single-report supervision after approval. Bind multi-run evidence only after the shared slot and coverage rules are approved. Retain affected-slot findings and prevent partial reductions from counting as complete. [CP-0061 Q1/Q9](../../../specs/tech-spec/health-followon-reduction.md#5-matrix-and-multi-run-reduction)

## Resolution

Keep protocol changes and supervised enforcement paused until the Owner decides. The Owner can reply with these lines.

```text
OQ-64-1 = B, closed protected capabilities
OQ-64-2 = A, schema v1 bound by the CP-0046 evaluation
OQ-64-3 = A, independently observed per-unit completion and canonical edge digest
OQ-64-4 = A, propose code registration or reuse for integrity mismatches
OQ-64-5 = A, single first and matrix after the slot contract
```

## Completeness checklist

- [x] Names all five unsettled choices, their risks and the recommended trust boundary.
- [x] Identifies the independently observed edge fact and the receipt's signing authority.
- [x] Records holding the implementation as the first resolution step.
