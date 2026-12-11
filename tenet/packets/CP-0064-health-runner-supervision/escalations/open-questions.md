# CP-0064 open questions

These questions block a complete implementation contract. The build contract in `tenet/specs/plan/0.1.x.md` names each question where its text is provisional. This file does not change protected health or CI specifications.

## OQ-64-1 · Which producer capabilities count as protected supervision?

**Options**

1. Only a Tenet-owned built-in verifier.
2. A Tenet-owned verifier plus a host-integrated adapter whose telemetry crosses a protected trust boundary.
3. Treat any analyzer that emits `runner_receipt` as trusted.

**Recommendation**

Use option 2, but keep the capability closed: `built-in-verifier` or `adapter-verified`, with the adapter's permission and identity attested by the protected host binding. Self-declared CLI output remains `coverage_unverified` and advisory.

## OQ-64-2 · What exact `runner_receipt` shape and signature placement are normative?

**Options**

1. An unsigned receipt inside the admitted bundle, later covered by the CP-0046 signed evaluation receipt.
2. A separately signed receipt in `refs/tenet/evidence/<subject-digest>/<id>.json`.
3. A mutable records-ref receipt plus a digest in the bundle.

**Recommendation**

Use option 1 for the protected-runner fact and bind its canonical digest in the CP-0046-signed evaluation receipt. Do not create another mutable or signed store. Proposed receipt shape:

```json
{
  "schema_version": 1,
  "capability": "built-in-verifier",
  "run_id": "<run>",
  "attempt": 1,
  "check": "<check>",
  "tested_commit": "<sha>",
  "base_commit": "<sha>",
  "executable_sha256": "sha256:<hex>",
  "config_sha256": "sha256:<hex>",
  "report_sha256": "sha256:<hex>",
  "expected_scope_sha256": "sha256:<hex>",
  "files": [{"path": "<path>", "source_sha256": "sha256:<hex>"}],
  "modules": [{"id": "<module>", "files_parsed": 0, "edge_count": 0}]
}
```

The receipt must be canonical JSON, byte-bounded by the bundle rules, sorted by path/module, and embedded in the CP-0046 evidence subject. The exact field spelling remains Owner-pending.

## OQ-64-3 · What proves that a protected runner did not silently omit an R-176 edge?

**Options**

1. Trust the protected runner's emitted completion counts and make the adapter binary and telemetry permission part of the trust boundary.
2. Run the analyzer twice under two independent protected adapters and compare normalized graphs.
3. Reconstruct graph facts in Tenet's own verifier for every supported language.

**Recommendation**

Use option 1 first with explicit per-file source digests and per-module `{files_parsed, edge_count}`. Require the protected runner to produce telemetry at the parser/import-extraction boundary, not from subject-side report metadata. Use option 2 for an optional stronger assurance capability. Option 3 is too broad for this packet and belongs to tool-specific support.

The health spec must still treat a self-declared `complete: true` graph without an admitted protected receipt as `unknown` and give it no enforce or tightening credit.

## OQ-64-4 · How are absent, partial, stale, duplicate or failed receipts classified?

**Options**

1. Required evidence gaps are `TN-GATE-UNKNOWN` and fail an applicable `enforce` check through CI §10; advisory indicators remain `coverage_unverified`.
2. Every receipt gap is always `failure`, including optional indicators.
3. Keep the report and lower its mode to `detected`.

**Recommendation**

Use option 1. This matches the existing mode split and [health §7 Q6](../../../specs/tech-spec/health.md#7-paired-hunk-finding-ratchet), pending the Owner: required protected supervision or unproved coverage produces `unknown`, no gate credit and no silent fallback. Add or reuse exact diagnostic codes only after the Owner decides the code registration text.

## OQ-64-5 · How does supervision bind matrix and secondary report slots?

**Options**

1. Require exactly one receipt per pinned `(check, shard_id, slot)` and refuse a missing or swapped receipt.
2. Permit one check-level receipt to cover every shard.
3. Delay protected supervision to after CP-0061 matrix reduction.

**Recommendation**

Use option 1. It follows [health-followon-reduction §5 Q1/Q9](../../../specs/tech-spec/health-followon-reduction.md#5-matrix-and-multi-run-reduction), pending the Owner: pin the slot manifest, then bind one protected receipt to each required slot. A matrix check is incomplete if any required slot lacks a matching receipt.

## Proposed protected specification text

If the Owner approves these recommendations, add a protected-runner paragraph to health.md §1:

> A subject report's `coverage.complete` is self-declared until an admitted `runner_receipt` independently binds the run, attempt, check, tested and base commits, executable, config and raw report bytes. Protected receipts enumerate the expected and actually analyzed files and required per-module units. Missing, partial, stale, duplicate-conflict or swapped receipts yield `coverage_unverified`; optional health remains advisory/unknown, and applicable enforce-required checks fail through CI §10.

Add a matching ci.md §5 sentence:

> The protected attest job admits a health `runner_receipt` only when its canonical scope and binding match the evaluated bundle and pinned target policy. The receipt is included in the CP-0046 signed evaluation subject; it is not a separate mutable store.

These exact changes are proposals only and are not applied by this spec packet.
