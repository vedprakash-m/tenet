import assert from "node:assert/strict";
import test from "node:test";
import { sha256 } from "../../dist/core/hash.js";
import {
  buildPairedHunks,
  evaluateHealth,
  healthScopeDigest,
  requiredHealthChecks,
} from "../../dist/verify/health.js";
import {
  defaultHealthWaiverExpiry,
  evaluateHealthWaiver,
  healthCounters,
  healthTamper,
} from "../../dist/verify/health-governance.js";
import { reduceHealthReports } from "../../dist/verify/health-matrix.js";
import {
  canonicalOccurrences,
  compareHunks,
  compareOccurrences,
  hunkRange,
  overlaps,
  pairedHunksEligible,
  pairedRefusal,
  pairHunkFindings,
} from "../../dist/verify/health-paired.js";
import {
  applyHealthDecisions,
  healthCard,
  recordedHealthDecisions,
} from "../../dist/verify/health-record.js";
import {
  canTighten,
  recoverHealthBaseline,
  snapshotDigest,
  tightenHealthBaseline,
  type Overlay,
  type Snapshot,
  type TightenGates,
} from "../../dist/verify/health-tighten.js";

const h256 = (fill: string) => `sha256:${fill.repeat(64)}`;

const sampleArea = {
  paths: ["src/pay/**"],
  source: "tenet.yaml" as const,
  owners: ["payments"],
};
const sampleAreas = new Map([["payments", sampleArea]]);
const sampleIndicator = {
  kind: "finding_set" as const,
  area: "payments",
  check: "check-pay",
  mode: "enforce" as const,
  scope_globs: ["src/pay/**"],
  exclude_globs: [],
  scope: "touched_lines" as const,
  rule_scope: "lint",
  max_new: 0,
};
const samplePolicy = {
  standard: "0.1.1",
  level: "verify" as const,
  rules: { "health-ratchet": "enforce" as const },
  owners: [
    {
      id: "payments",
      name: "Payments owner",
      roles: ["owner"],
      forge_accounts: ["pay-owner", "reviewer"],
    },
  ],
  checks: {
    "check-pay": {
      run: "checker",
      report: "tenet-health-json" as const,
      inputs: [],
      suppression_patterns: ["tenet-supp-marker"],
      tool: { name: "checker", version: "1.0.0", config_digest: h256("1") },
    },
  },
  health: {
    indicators: { "pay-lint": sampleIndicator },
  },
};

function makeWaiverInput(overrides: Record<string, unknown> = {}) {
  return {
    policy: samplePolicy,
    area: sampleArea,
    indicator: sampleIndicator,
    subject: {
      evaluation_id: "eval-1",
      author: "author-1",
      committers: ["committer-1"],
      bots: ["tenet-bot"],
    },
    claim: { id: "pay-lint", area: "payments", status: "regressed" as const },
    decision: {
      kind: "waive",
      name: "accept-health-regression",
      evaluation_id: "eval-1",
      target: "pay-lint",
      scope: { area: "payments", indicator: "pay-lint" },
      actor: { forge_account: "pay-owner" },
      proof: { strength: "forge-verified" },
      reason: "approved rollout exception",
      expiry: "2026-12-30T00:00:00Z",
    },
    evaluatedAt: new Date("2026-12-15T00:00:00Z"),
    ...overrides,
  };
}

test("health-governance: evaluateHealthWaiver validates owners, fields, expiry, evaluation_id and tamper", () => {
  assert.equal(defaultHealthWaiverExpiry(new Date("2026-12-01T00:00:00Z"), 90), "2026-12-31T00:00:00Z");

  assert.deepEqual(evaluateHealthWaiver(makeWaiverInput()), {
    disposition: "waived",
    verifiedCredit: 0,
  });

  // Unowned area returns TN-GATE-UNKNOWN; unmapped actor returns TN-DEC-ACTOR
  const noOwnersPolicy = { ...samplePolicy, owners: [] };
  assert.deepEqual(
    evaluateHealthWaiver(makeWaiverInput({ area: { ...sampleArea, owners: [] }, indicator: { ...sampleIndicator } })),
    { code: "TN-GATE-UNKNOWN" },
  );
  assert.deepEqual(
    evaluateHealthWaiver(makeWaiverInput({ policy: { ...noOwnersPolicy, owners: [{ id: "other", name: "O", roles: ["owner"], forge_accounts: ["x"] }] } })),
    { code: "TN-GATE-UNKNOWN" },
  );

  // Every individual disjunct on lines 44-50 must reject with TN-DEC-ACTOR
  const base = makeWaiverInput();
  const badVariants = [
    { claim: { ...base.claim, status: "holding" as const } },
    { decision: { ...base.decision, actor: {} } },
    { decision: { ...base.decision, actor: { forge_account: "intruder" } } },
    { decision: { ...base.decision, kind: "approve" } },
    { decision: { ...base.decision, name: "other-waiver" } },
    { decision: { ...base.decision, target: "other-indicator" } },
    { decision: { ...base.decision, scope: { area: "payments", indicator: "other" } } },
    { decision: { ...base.decision, scope: { area: "other", indicator: "pay-lint" } } },
    { decision: { ...base.decision, reason: "   " } },
    { decision: { ...base.decision, proof: { strength: "weak" } } },
  ];
  for (const variant of badVariants) {
    assert.deepEqual(evaluateHealthWaiver(makeWaiverInput(variant)), { code: "TN-DEC-ACTOR" });
  }

  // Self-waive vs valid person-present proof, expiry boundaries, stale evaluation_id
  assert.deepEqual(
    evaluateHealthWaiver(makeWaiverInput({ decision: { ...base.decision, actor: { forge_account: "pay-owner" } }, subject: { ...base.subject, author: "pay-owner" } })),
    { code: "TN-GATE-SELF-WAIVE" },
  );
  assert.deepEqual(
    evaluateHealthWaiver(makeWaiverInput({ policy: { ...samplePolicy, level: "advise" as const }, subject: { ...base.subject, author: "pay-owner" } })),
    { disposition: "waived", label: "self-waived", verifiedCredit: 0 },
  );
  assert.deepEqual(
    evaluateHealthWaiver(makeWaiverInput({ decision: { ...base.decision, expiry: "not-a-date" } })),
    { code: "TN-WAIVER-EXPIRED" },
  );
  assert.deepEqual(
    evaluateHealthWaiver(makeWaiverInput({ decision: { ...base.decision, expiry: "2026-12-15T00:00:00Z" } })),
    { code: "TN-WAIVER-EXPIRED" },
  );
  const stale = evaluateHealthWaiver(makeWaiverInput({ decision: { ...base.decision, evaluation_id: "eval-old" } }));
  assert.equal("status" in stale && stale.code, "TN-HEALTH-REGRESSED");
  assert.equal("diagnostics" in stale && stale.diagnostics?.[0]?.code, "TN-DEC-STALE");
});

test("health-governance: healthCounters window bounds and healthTamper observe/enforce modes", () => {
  const now = new Date("2026-12-15T00:00:00Z");
  const within = "2026-11-20T00:00:00Z";
  const exactCutoff = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const future = "2026-12-15T00:00:01Z";
  const observations = [
    { work_id: "w-invalid", indicator: "i", fp_key: "k", surfaced_at: "bad" },
    { work_id: "w-future", indicator: "i", fp_key: "k", surfaced_at: future },
    { work_id: "w-cutoff", indicator: "i", fp_key: "k", surfaced_at: exactCutoff },
    { work_id: "w-no-fp", indicator: "i", surfaced_at: "2026-12-15T00:00:00Z", waived: true, override: true },
    ...Array.from({ length: 19 }, (_, idx) => ({
      work_id: `w-${idx}`,
      indicator: "i",
      fp_key: `fp-${idx}`,
      surfaced_at: within,
      not_useful: idx < 2,
      adjudicated_false_block: idx === 0,
      waived: idx === 1,
      override: idx === 2,
    })),
  ];
  const counts = healthCounters(observations, ["ved", "payments", "ved"], now);
  assert.equal(counts.evaluatedChanges, 20);
  assert.equal(counts.surfacedFindings, 19);
  assert.equal(counts.notUseful, 2);
  assert.equal(counts.adjudicatedFalseBlocks, 1);
  assert.equal(counts.waived, 2);
  assert.equal(counts.overrides, 2);
  assert.equal(counts.status, "measured");
  // 2 * 10 = 20 > 19 AND 1 * 100 = 100 > 20 * 2
  assert.equal(counts.demotionFlag, true);

  // Observe-mode check skips configured suppression_patterns, while advise/enforce flags them
  const observePolicy = { ...samplePolicy, rules: { "health-ratchet": "observe" as const } };
  const changes = [
    { status: "M", before: "tenet.yaml", after: "tenet.yaml", hunks: [{ newStart: 1, newCount: 1, added: ["tenet-supp-marker"] }] },
    { status: "M", before: "src/pay/a.ts", after: "src/pay/a.ts", hunks: [{ newStart: 1, newCount: 1, added: ["// tenet-supp-marker"] }] },
    { status: "M", before: "src/pay/b.ts", after: "src/pay/b.ts", hunks: [{ newStart: 1, newCount: 1, added: ["// @ts-nocheck"] }] },
  ];
  const observed = healthTamper(observePolicy, changes, []);
  assert.deepEqual(observed.suppressionPaths, []);
  assert.deepEqual(observed.protectedPaths, ["tenet.yaml"]);
  assert.deepEqual(observed.watch, ["src/pay/b.ts"]);

  const enforced = healthTamper(samplePolicy, changes, []);
  assert.deepEqual(enforced.suppressionPaths, ["src/pay/a.ts"]);
  assert.deepEqual(enforced.rules, ["protected-surfaces", "tests-not-weakened"]);
});

test("health-paired: compareHunks, compareOccurrences, hunkRange, overlaps, eligibility and pairing edge cases", () => {
  assert.deepEqual(hunkRange(5, 0), [6, 6]);
  assert.deepEqual(hunkRange(5, 2), [5, 7]);
  assert.equal(overlaps({ line: 5, end_line: 5 }, 5, 5), false);
  assert.equal(overlaps({ line: 5, end_line: 6 }, 6, 8), true);
  assert.equal(overlaps({ line: 8, end_line: 8 }, 6, 8), false);

  const baseHunk = { old_path: "a.ts", new_path: "a.ts", old_start: 1, new_start: 1, old_end: 5, new_end: 5 };
  assert.equal(compareHunks({ ...baseHunk, old_path: null }, baseHunk) < 0, true);
  assert.equal(compareHunks(baseHunk, { ...baseHunk, old_path: null }) > 0, true);
  assert.equal(compareHunks(baseHunk, { ...baseHunk, old_path: "b.ts" }) < 0, true);
  assert.equal(compareHunks(baseHunk, { ...baseHunk, new_path: "b.ts" }) < 0, true);
  assert.equal(compareHunks(baseHunk, { ...baseHunk, old_start: 2 }) < 0, true);
  assert.equal(compareHunks(baseHunk, { ...baseHunk, new_start: 2 }) < 0, true);
  assert.equal(compareHunks(baseHunk, { ...baseHunk, old_end: 6 }) < 0, true);
  assert.equal(compareHunks(baseHunk, { ...baseHunk, new_end: 6 }) < 0, true);

  const occ = (over: Partial<{ rule_id: string; fp_key: string; line: number; end_line: number; symbol: string | null; snippet_hash: string }> = {}) => ({
    rule_id: "r1",
    fp_key: h256("1"),
    line: 10,
    end_line: 10,
    symbol: "fn",
    snippet_hash: h256("2"),
    ...over,
  });
  assert.equal(compareOccurrences(occ({ line: 9 }), occ()) < 0, true);
  assert.equal(compareOccurrences(occ(), occ({ end_line: 11 })) < 0, true);
  assert.equal(compareOccurrences(occ({ rule_id: "a" }), occ({ rule_id: "b" })) < 0, true);
  assert.equal(compareOccurrences(occ({ symbol: null }), occ({ symbol: "fn" })) < 0, true);
  assert.equal(compareOccurrences(occ({ snippet_hash: h256("1") }), occ({ snippet_hash: h256("2") })) < 0, true);
  assert.equal(compareOccurrences(occ({ fp_key: h256("1") }), occ({ fp_key: h256("2") })) < 0, true);
  assert.equal(canonicalOccurrences([occ(), occ()]).length, 1);

  assert.equal(pairedHunksEligible({ kind: "finding_set", scope: "touched_lines", paired_hunks: true }, "tenet-health-json"), true);
  assert.equal(pairedHunksEligible({ kind: "finding_set", scope: "touched_lines", paired_hunks: true }, "sarif"), true);
  assert.equal(pairedHunksEligible({ kind: "finding_set", scope: "touched_lines", paired_hunks: true }, "lcov"), false);
  assert.equal(pairedHunksEligible({ kind: "scalar", scope: "touched_lines", paired_hunks: true }, "sarif"), false);

  const basis = {
    check: "check-pay",
    target_commit: "t",
    base_commit: "b",
    tested_commit: "head",
    max_new: 0,
    allowances: { [h256("1")]: 1 },
  };
  const baseEv = {
    commit: "b",
    check: "check-pay",
    report_sha256: h256("a"),
    bytes_sha256: h256("a"),
    complete: true,
  };
  const testedEv = {
    commit: "head",
    report_sha256: h256("b"),
    bytes_sha256: h256("b"),
    shifted: 1,
  };
  assert.equal(pairedRefusal(basis, "unproved-supervision", null, "TN-GATE-UNKNOWN").code, "TN-GATE-UNKNOWN");
  assert.equal(
    pairHunkFindings({ ...basis, supervision: "required-unproved" }, baseEv, testedEv, []).detail?.reason,
    "unproved-supervision",
  );
  assert.equal(
    pairHunkFindings(basis, baseEv, testedEv, [{ hunk_id: 1, old_path: "a.ts", new_path: "a.ts", old_start: 1, old_end: 5, new_start: 1, new_end: 5, old: [], new: [] }]).detail?.reason,
    "wrong-hunk-scope",
  );
  assert.equal(
    pairHunkFindings(basis, baseEv, testedEv, [{ hunk_id: 0, old_path: "a.ts", new_path: "a.ts", old_start: 1, old_end: 5, new_start: 1, new_end: 5, old: [occ({ line: 9, end_line: 9 })], new: [] }]).detail?.reason,
    "wrong-hunk-scope",
  );
  assert.equal(
    pairHunkFindings(basis, baseEv, testedEv, [{ hunk_id: 0, old_path: "a.ts", new_path: "a.ts", old_start: 1, old_end: 5, new_start: 1, new_end: 5, old: [], new: [occ({ line: 9, end_line: 9 })] }]).detail?.reason,
    "wrong-hunk-scope",
  );

  const renamed = pairHunkFindings(basis, baseEv, testedEv, [
    {
      hunk_id: 0,
      old_path: "old.ts",
      new_path: "new.ts",
      old_start: 1,
      old_end: 20,
      new_start: 1,
      new_end: 20,
      old: [occ({ line: 2, end_line: 2 }), occ({ line: 3, end_line: 3 })],
      new: [occ({ line: 2, end_line: 2 }), occ({ line: 3, end_line: 3 })],
    },
  ]);
  assert.equal(renamed.rename_matched, true);
  assert.equal(renamed.matched, 2);
  assert.equal(renamed.credited, 1);
  assert.equal(renamed.excess, 1);
  assert.equal(renamed.status, "regressed");

  // Same-path edit and null-old-path addition must NOT set rename_matched
  const samePath = pairHunkFindings(basis, baseEv, testedEv, [
    {
      hunk_id: 0,
      old_path: "same.ts",
      new_path: "same.ts",
      old_start: 1,
      old_end: 10,
      new_start: 1,
      new_end: 10,
      old: [occ({ line: 2, end_line: 2 })],
      new: [occ({ line: 2, end_line: 2 })],
    },
  ]);
  assert.equal(samePath.rename_matched, false);
  const nullOldPath = pairHunkFindings(basis, baseEv, testedEv, [
    {
      hunk_id: 0,
      old_path: null,
      new_path: "added.ts",
      old_start: 1,
      old_end: 10,
      new_start: 1,
      new_end: 10,
      old: [occ({ line: 2, end_line: 2 })],
      new: [occ({ line: 2, end_line: 2 })],
    },
  ]);
  assert.equal(nullOldPath.rename_matched, false);
});

test("health-matrix: invalid manifests, unknown slots, raw report compose and non-additive scalars", () => {
  const scope = healthScopeDigest(
    { ...sampleIndicator, kind: "scalar", population: "area", unit: "ratio", direction: "up", tolerance: { kind: "absolute", value: 0 } },
    sampleArea,
  );
  const rawBase = {
    name: "cov",
    report: "lcov" as const,
    matrix: {
      mode: "matrix-distinct" as const,
      shards: [
        { id: "a", job: "cov-a", scope_globs: ["src/pay/a/**"] },
        { id: "b", job: "cov-b", scope_globs: ["src/pay/b/**"] },
      ],
    },
  };
  const lcovReport = (n: number, d: number) => ({
    format: "lcov" as const,
    numerator: n,
    denominator: d,
    rawItems: 1,
  });
  const composedRaw = reduceHealthReports(rawBase, {}, [
    { shard_id: "a", sha256: "a", report: lcovReport(3, 5) },
    { shard_id: "b", sha256: "b", report: lcovReport(4, 5) },
  ]);
  assert.equal(composedRaw?.status, "pass");
  if (composedRaw?.status === "pass") {
    const slot = composedRaw.slots.report;
    assert.ok(slot && !("coverage" in slot));
    assert.equal(slot.numerator, 7);
    assert.equal(slot.denominator, 10);
    assert.equal(slot.rawItems, 2);
  }

  // Mismatched format across shards -> conflicting-payload
  const mismatch = reduceHealthReports(rawBase, {}, [
    { shard_id: "a", sha256: "a", report: lcovReport(3, 5) },
    { shard_id: "b", sha256: "b", report: { format: "cobertura", numerator: 4, denominator: 5, rawItems: 1 } },
  ]);
  assert.equal(mismatch?.status, "refused");
  if (mismatch?.status === "refused") assert.equal(mismatch.detail.reason, "conflicting-payload");

  // Invalid manifest cases: empty shards, duplicate shard id, missing selector on distinct shard
  for (const shards of [
    [],
    [{ id: "a", job: "j1", scope_globs: ["src/pay/a/**"] }, { id: "a", job: "j2", scope_globs: ["src/pay/b/**"] }],
    [{ id: "a", job: "j1", scope_globs: [] }],
  ]) {
    const bad = reduceHealthReports({ ...rawBase, matrix: { mode: "matrix-distinct", shards } }, {}, []);
    assert.equal(bad?.status, "refused");
    if (bad?.status === "refused") assert.equal(bad.detail.reason, "invalid-manifest");
  }

  // Unknown slot
  const straySlot = reduceHealthReports(rawBase, {}, [
    { shard_id: "a", slot: "bogus", sha256: "a", report: lcovReport(1, 1) },
  ]);
  assert.equal(straySlot?.status, "refused");
  if (straySlot?.status === "refused") {
    assert.equal(straySlot.detail.reason, "unknown-slot");
    assert.equal(straySlot.detail.slot, "bogus");
  }

  // Float value scalar or non-safe integer scalar -> non-additive-scalar
  const makeNative = (entry: Record<string, unknown>, analyzedPath = "src/pay/a/x.ts") => ({
    format: "tenet-health-json" as const,
    scope_digest: scope,
    coverage: { complete: true, analyzed_paths: [analyzedPath] },
    entries: [{ area: "payments", indicator: "r", kind: "scalar" as const, population: "area" as const, unit: "ratio", direction: "up" as const, ...entry }],
    findings: [],
    rawItems: 0,
  });
  for (const [badA, badB] of [
    [{ value: 0.5, numerator: 1, denominator: 2 }, { numerator: 1, denominator: 2 }],
    [{ numerator: 0.5, denominator: 2 }, { numerator: 0.5, denominator: 2 }],
    [{ numerator: 1, denominator: 2.5 }, { numerator: 1, denominator: 2.5 }],
    [{ numerator: 1, denominator: 2, unit: "percent" }, { numerator: 1, denominator: 2 }],
    [{ numerator: 1, denominator: 2, direction: "down" }, { numerator: 1, denominator: 2 }],
    [{ numerator: 1, denominator: 2, population: "touched" }, { numerator: 1, denominator: 2 }],
  ]) {
    const nonAdditive = reduceHealthReports(
      { ...rawBase, report: "tenet-health-json" },
      {},
      [
        { shard_id: "a", sha256: "a", report: makeNative(badA, "src/pay/a/x.ts") },
        { shard_id: "b", sha256: "b", report: makeNative(badB, "src/pay/b/y.ts") },
      ],
    );
    assert.equal(nonAdditive?.status, "refused");
    if (nonAdditive?.status === "refused") assert.equal(nonAdditive.detail.reason, "non-additive-scalar");
  }
});

test("health-tighten: scalar monotonicity and canTighten boundary conditions", () => {
  const gates: TightenGates = {
    protected_tip: true,
    policy_resolved: true,
    evidence_proved: true,
    run_complete: true,
    waived: false,
  };
  const covObs = {
    status: "holding" as const,
    mode: "enforce" as const,
    kind: "scalar" as const,
    scope: "area" as const,
    direction: "up" as const,
    identity: { tool: "checker", tool_version: "1.0.0", config_digest: h256("1"), scope_digest: h256("2") },
    limits: { numerator: 9, denominator: 10 },
  };
  assert.equal(canTighten(gates, covObs), true);
  assert.equal(canTighten({ ...gates, waived: true }, covObs), false);
  assert.equal(canTighten(gates, { ...covObs, scope: "touched_lines" }), false);
  assert.equal(canTighten(gates, { ...covObs, mode: "advise" }), false);
  assert.equal(canTighten(gates, { ...covObs, status: "regressed" }), false);
  assert.equal(canTighten(gates, { ...covObs, status: "improved", kind: "finding_set", scope: "touched_lines" }), false);

  const floor = {
    sha256: h256("f"),
    baseline: {
      schema_version: 1 as const,
      entries: {
        "payments::ratio": {
          area: "payments",
          indicator: "ratio",
          kind: "scalar" as const,
          tool: "checker",
          tool_version: "1.0.0",
          config_digest: h256("1"),
          scope_digest: h256("2"),
          numerator: 5,
          denominator: 10,
        },
      },
    },
  };
  const makeSnap = (num: number, den: number, predecessor: string | null): { snapshot: Snapshot; snapshot_sha256: string } => {
    const snapshot: Snapshot = {
      schema_version: 1,
      repository: "tenet/test",
      main_commit: "a".repeat(40),
      floor_sha256: floor.sha256,
      health_basis_digest: h256("3"),
      predecessor_sha256: predecessor,
      entries: {
        "payments::ratio": {
          area: "payments",
          indicator: "ratio",
          kind: "scalar",
          tool: "checker",
          tool_version: "1.0.0",
          config_digest: h256("1"),
          scope_digest: h256("2"),
          reset_seq: 0,
          numerator: num,
          denominator: den,
        },
      },
    };
    return { snapshot, snapshot_sha256: snapshotDigest(snapshot) };
  };

  // Equal or tightened scalar recovers cleanly; loosened scalar does not advance chain
  const tightened = makeSnap(6, 10, null);
  const loosened = makeSnap(4, 10, tightened.snapshot_sha256);
  const recUp = recoverHealthBaseline(floor, null, [tightened, loosened], () => true, () => "up");
  assert.equal(recUp.status, "recovered");
  if (recUp.status === "recovered") assert.deepEqual(recUp.chain, [tightened.snapshot_sha256]);

  // Direction "down": numerator falling is valid tightening
  const downStart: Overlay = {
    schema_version: 1,
    main_commit: "a".repeat(40),
    floor_sha256: floor.sha256,
    health_basis_digest: h256("3"),
    snapshot_sha256: h256("0"),
    entries: {
      "payments::ratio": {
        area: "payments",
        indicator: "ratio",
        kind: "scalar",
        tool: "checker",
        tool_version: "1.0.0",
        config_digest: h256("1"),
        scope_digest: h256("2"),
        reset_seq: 0,
        numerator: 5,
        denominator: 10,
      },
    },
  };
  const downBetter = makeSnap(3, 10, downStart.snapshot_sha256);
  const recDown = recoverHealthBaseline(floor, downStart, [downBetter], () => true, () => "down");
  assert.equal(recDown.status, "recovered");
  if (recDown.status === "recovered") assert.deepEqual(recDown.chain, [downBetter.snapshot_sha256]);

  // Float value scalar tightening via tightenHealthBaseline
  const tightResult = tightenHealthBaseline(floor, null, {
    repository: "tenet/test",
    main_commit: "a".repeat(40),
    records_tip: null,
    predecessor_sha256: null,
    gates,
    observations: {
      "payments::ratio": { ...covObs, status: "improved", limits: { value: 0.75 } },
    },
  });
  assert.equal(tightResult.status, "apply");
  if (tightResult.status === "apply") {
    assert.equal(tightResult.overlay.entries["payments::ratio"]?.value, 0.75);
  }
});

test("health-record: recordedHealthDecisions, applyHealthDecisions and cyclicEdges healthCard", () => {
  const validDecision = (overrides: Record<string, unknown> = {}) => ({
    kind: "waive",
    name: "accept-health-regression",
    request_id: h256("9"),
    evaluation_id: "eval-1",
    target: "pay-lint",
    scope: { area: "payments", indicator: "pay-lint" },
    subject: { kind: "commit", digest: `sha1:${"a".repeat(40)}`, base: `sha1:${"b".repeat(40)}` },
    actor: "pay-owner",
    reason: "temporary exception",
    expiry: "2026-12-30T00:00:00Z",
    proof: { strength: "forge-verified", via: "github-review", policy_revision: `sha1:${"b".repeat(40)}` },
    ...overrides,
  });
  const obs = (decision: unknown, extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      kind: "decision-observation",
      data: {
        repository: "ved/tenet",
        pr: 42,
        decision,
        observation: { forge_actor: "pay-owner" },
        ...extra,
      },
    });

  const records = recordedHealthDecisions(
    {
      "observations/pr-99/other.json": obs(validDecision(), { pr: 99 }),
      "observations/pr-42/bad-json.json": "{not json",
      "observations/pr-42/wrong-kind.json": JSON.stringify({ kind: "other", data: { repository: "ved/tenet", pr: 42 } }),
      "observations/pr-42/wrong-repo.json": obs(validDecision(), { repository: "other/repo" }),
      "observations/pr-42/invalid-schema.json": obs({ kind: "waive" }),
      "observations/pr-42/good.json": obs(validDecision()),
      "observations/pr-42/no-actor.json": JSON.stringify({
        kind: "decision-observation",
        data: { repository: "ved/tenet", pr: 42, decision: validDecision() },
      }),
    },
    "ved/tenet",
    42,
  );
  assert.equal(records.length, 2);
  assert.equal(records[0]?.account, "pay-owner");
  assert.equal(records[1]?.account, undefined);

  const tested = { commit: `sha1:${"a".repeat(40)}`, kind: "head" as const, head: `sha1:${"a".repeat(40)}`, base: `sha1:${"b".repeat(40)}` };
  const makeResult = () => ({
    indicator: "pay-lint",
    area: "payments",
    mode: "enforce" as const,
    mandatory: true,
    blocks: true,
    gateCredit: 0,
    status: "regressed" as const,
    code: "TN-HEALTH-REGRESSED",
  });

  // Conflicting scopes with same evaluation_id refuse to apply
  const conflicting = [makeResult()];
  applyHealthDecisions({
    results: conflicting,
    policy: samplePolicy as never,
    areas: sampleAreas,
    records: [
      { decision: validDecision() as never, account: "pay-owner" },
      { decision: validDecision({ expiry: "2026-12-31T00:00:00Z" }) as never, account: "reviewer" },
    ],
    tested,
    evaluation: "eval-1",
    subject: { author: "other", committers: [] },
    now: new Date("2026-12-15T00:00:00Z"),
  });
  assert.equal(conflicting[0]?.status, "regressed");

  // Malformed scope entry is skipped when alone, invalid actor surfaces code note, then valid waiver waives
  const badScopeOnly = [makeResult()];
  applyHealthDecisions({
    results: badScopeOnly,
    policy: samplePolicy as never,
    areas: sampleAreas,
    records: [{ decision: validDecision({ scope: "bad-scope" }) as never, account: "pay-owner" }],
    tested,
    evaluation: "eval-1",
    subject: { author: "other", committers: [] },
    now: new Date("2026-12-15T00:00:00Z"),
  });
  assert.equal(badScopeOnly[0]?.status, "regressed");

  // Each individual eligibility filter clause excludes mismatched records without applying or emitting notes
  const ineligibleRecords = [
    { decision: validDecision() as never },
    { decision: validDecision({ name: "other" }) as never, account: "pay-owner" },
    { decision: validDecision({ kind: "approve" }) as never, account: "pay-owner" },
    { decision: validDecision({ target: "other" }) as never, account: "pay-owner" },
    {
      decision: validDecision({
        proof: { strength: "forge-verified", via: "github-review", policy_revision: `sha1:${"c".repeat(40)}` },
      }) as never,
      account: "pay-owner",
    },
    {
      decision: validDecision({
        subject: { kind: "commit", digest: `sha1:${"c".repeat(40)}`, base: `sha1:${"b".repeat(40)}` },
      }) as never,
      account: "pay-owner",
    },
    {
      decision: validDecision({
        subject: { kind: "commit", digest: `sha1:${"a".repeat(40)}`, base: `sha1:${"c".repeat(40)}` },
      }) as never,
      account: "pay-owner",
    },
  ];
  for (const record of ineligibleRecords) {
    const candidate = [makeResult()];
    const skippedNotes = applyHealthDecisions({
      results: candidate,
      policy: samplePolicy as never,
      areas: sampleAreas,
      records: [record],
      tested,
      evaluation: "eval-1",
      subject: { author: "other", committers: [] },
      now: new Date("2026-12-15T00:00:00Z"),
    });
    assert.equal(candidate[0]?.status, "regressed");
    assert.deepEqual(skippedNotes, []);
  }

  const applied = [makeResult()];
  const notes = applyHealthDecisions({
    results: applied,
    policy: samplePolicy as never,
    areas: sampleAreas,
    records: [
      { decision: validDecision() as never, account: "intruder" },
      { decision: validDecision() as never, account: "pay-owner" },
    ],
    tested,
    evaluation: "eval-1",
    subject: { author: "other", committers: [] },
    now: new Date("2026-12-15T00:00:00Z"),
  });
  assert.equal(applied[0]?.status, "waived");
  assert.equal(applied[0]?.blocks, false);
  assert.equal(applied[0]?.code, undefined);
  assert.deepEqual(notes, ["TN-DEC-ACTOR pay-lint", "pay-lint · waived"]);

  // healthCard adds cyclic edge hints to blocking_regressed vs advisory_regressed
  const card = healthCard([
    {
      indicator: "arch",
      area: "payments",
      mode: "enforce",
      mandatory: true,
      blocks: true,
      gateCredit: 0,
      status: "regressed",
      cyclicEdges: [{ from_module: "a", to_module: "b", kind: "cyclic_edge", rule_id: "r176-cycle", hint: "a -> b" }],
    },
    {
      indicator: "arch-adv",
      area: "payments",
      mode: "advise",
      mandatory: false,
      blocks: false,
      gateCredit: 0,
      status: "regressed",
      cyclicEdges: [{ from_module: "c", to_module: "d", kind: "cyclic_edge", rule_id: "r176-cycle", hint: "c -> d" }],
    },
  ]);
  assert.ok(card.sections.blocking_regressed.includes("a -> b"));
  assert.ok(card.sections.advisory_regressed.includes("c -> d"));
});

test("health: buildPairedHunks error/referenced/shifted paths, architecture validation and requiredHealthChecks", () => {
  // Missing oldStart throws TN-GATE-UNKNOWN
  assert.throws(
    () =>
      buildPairedHunks(
        [{ status: "M", before: "src/pay/a.ts", after: "src/pay/a.ts", hunks: [{ newStart: 1, newCount: 1 }] }],
        [],
        [],
        sampleIndicator,
        sampleArea,
        sampleAreas,
        {},
      ),
    /diff hunk without old range/,
  );

  // referenced_paths on deleted file increments excess above zero; shifted finding outside hunk increments shifted
  const refFinding = {
    rule_id: "dead-ref",
    file: "src/pay/live.ts",
    line: 50,
    end_line: 50,
    snippet_hash: h256("5"),
    referenced_paths: ["src/pay/gone.ts"],
  };
  const built = buildPairedHunks(
    [
      { status: "D", before: "src/pay/gone.ts", hunks: [{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 0 }] },
      { status: "M", before: "src/pay/live.ts", after: "src/pay/live.ts", hunks: [{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 }] },
    ],
    [],
    [refFinding, { rule_id: "shift", file: "src/pay/live.ts", line: 90, end_line: 90, snippet_hash: h256("6") }],
    sampleIndicator,
    sampleArea,
    sampleAreas,
    {},
  );
  assert.equal(built.referenced.size, 1);
  assert.equal(built.shifted, 1);

  const refScope = healthScopeDigest({ ...sampleIndicator, paired_hunks: true }, sampleArea);
  const refBytes = Buffer.from(
    JSON.stringify({
      schema_version: 1,
      coverage: { complete: true, analyzed_paths: ["src/pay/live.ts"] },
      scope_digest: refScope,
      entries: [{ kind: "finding_set", area: "payments", indicator: "pay-lint", findings: [refFinding] }],
    }),
  );
  const baseEmpty = Buffer.from(
    JSON.stringify({
      schema_version: 1,
      coverage: { complete: true, analyzed_paths: ["src/pay/live.ts"] },
      scope_digest: refScope,
      entries: [{ kind: "finding_set", area: "payments", indicator: "pay-lint", findings: [] }],
    }),
  );
  const [pairedRef] = evaluateHealth({
    policy: { ...samplePolicy, health: { indicators: { "pay-lint": { ...sampleIndicator, paired_hunks: true } } } },
    areas: sampleAreas,
    baseline: {
      schema_version: 1,
      entries: {
        "payments::pay-lint": {
          area: "payments",
          indicator: "pay-lint",
          kind: "finding_set",
          tool: "checker",
          tool_version: "1.0.0",
          config_digest: h256("1"),
          scope_digest: refScope,
          allowed_counts: {},
        },
      },
    },
    changes: [
      { status: "D", before: "src/pay/gone.ts", hunks: [{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 0 }] },
      { status: "M", before: "src/pay/live.ts", after: "src/pay/live.ts", hunks: [{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 }] },
    ],
    subject: { target: "t", diffBase: "b", tested: "h" },
    reports: [
      {
        check: "check-pay",
        format: "tenet-health-json",
        exitCode: 0,
        bytes: refBytes,
        baseBytes: baseEmpty,
        pairedHunks: {
          base_commit: "b",
          tested_commit: "h",
          target_commit: "t",
          check: "check-pay",
          scope_digest: refScope,
          base_report_sha256: sha256(baseEmpty),
          tested_report_sha256: sha256(refBytes),
          hunks: built.hunks,
        },
      },
    ],
  });
  assert.equal(pairedRef?.status, "regressed", JSON.stringify(pairedRef));
  assert.equal(pairedRef?.findingKeys?.length, 1);

  // Architecture module_map_digest drift returns TN-HEALTH-PROVENANCE
  const archInd = {
    kind: "finding_set" as const,
    area: "payments",
    check: "check-pay",
    mode: "enforce" as const,
    scope_globs: ["src/pay/**"],
    exclude_globs: [],
    scope: "area" as const,
    rule_scope: "architecture",
    max_new: 0,
  };
  const archPolicy = {
    ...samplePolicy,
    health: {
      architecture: { modules: { pay: { paths: ["src/pay/**"], area: "payments" } } },
      indicators: { arch: archInd },
    },
  };
  const archScope = healthScopeDigest(archInd, sampleArea);
  const archBaseline = {
    schema_version: 1 as const,
    entries: {
      "payments::arch": {
        area: "payments",
        indicator: "arch",
        kind: "finding_set" as const,
        tool: "checker",
        tool_version: "1.0.0",
        config_digest: h256("1"),
        scope_digest: archScope,
        allowed_counts: {},
      },
    },
  };
  const archBytes = (modDigest: string, modules = ["pay"], analyzedModules = ["pay"]) =>
    Buffer.from(
      JSON.stringify({
        schema_version: 1,
        coverage: { complete: true, analyzed_modules: analyzedModules },
        scope_digest: archScope,
        entries: [
          {
            kind: "finding_set",
            area: "payments",
            indicator: "arch",
            findings: [],
            architecture_graph: { modules, edges: [], module_map_digest: modDigest },
          },
        ],
      }),
    );
  const archChanges = [{ status: "M", before: "src/pay/a.ts", after: "src/pay/a.ts", hunks: [{ newStart: 1, newCount: 1 }] }];
  const [archDrift] = evaluateHealth({
    policy: archPolicy,
    areas: sampleAreas,
    changes: archChanges,
    baseline: archBaseline,
    reports: [{ check: "check-pay", format: "tenet-health-json", exitCode: 0, bytes: archBytes(h256("e")) }],
  });
  assert.equal(archDrift?.status, "unknown");
  assert.equal(archDrift?.code, "TN-HEALTH-PROVENANCE");

  const [extraMod] = evaluateHealth({
    policy: archPolicy,
    areas: sampleAreas,
    changes: archChanges,
    baseline: archBaseline,
    reports: [{ check: "check-pay", format: "tenet-health-json", exitCode: 0, bytes: archBytes(h256("1"), ["pay", "extra"], ["pay", "extra"]) }],
  });
  assert.equal(extraMod?.status, "unknown");
  assert.equal(extraMod?.code, "TN-HEALTH-PROVENANCE");

  const [failedCheck] = evaluateHealth({
    policy: archPolicy,
    areas: sampleAreas,
    changes: archChanges,
    baseline: archBaseline,
    reports: [{ check: "check-pay", format: "tenet-health-json", exitCode: 1, bytes: archBytes(h256("1")) }],
  });
  assert.equal(failedCheck?.status, "unknown");
  assert.equal(failedCheck?.code, "TN-GATE-UNKNOWN");

  const [badDigest] = evaluateHealth({
    policy: archPolicy,
    areas: sampleAreas,
    changes: archChanges,
    baseline: archBaseline,
    reports: [{ check: "check-pay", format: "tenet-health-json", exitCode: 0, configDigest: h256("9"), bytes: archBytes(h256("1")) }],
  });
  assert.equal(badDigest?.status, "unknown");
  assert.equal(badDigest?.code, "TN-HEALTH-CONFIG-CHANGED");

  // requiredHealthChecks adds enforce checks when changes match or are absent, omits when untouched or advise-capped
  const enforcePolicy = { ...samplePolicy, health: { indicators: { "pay-lint": { ...sampleIndicator, paired_hunks: true } } } };
  const reqCapped = requiredHealthChecks(samplePolicy, sampleAreas, undefined, ["lint"]);
  assert.deepEqual([...reqCapped], ["lint"]);
  const reqAll = requiredHealthChecks(enforcePolicy, sampleAreas, undefined, ["lint"]);
  assert.deepEqual([...reqAll].sort(), ["check-pay", "lint"]);
  const reqUntouched = requiredHealthChecks(
    enforcePolicy,
    sampleAreas,
    [{ status: "M", before: "docs/readme.md", after: "docs/readme.md", hunks: [{ newStart: 1, newCount: 1 }] }],
    ["lint"],
  );
  assert.deepEqual([...reqUntouched], ["lint"]);
  const reqTouched = requiredHealthChecks(
    enforcePolicy,
    sampleAreas,
    [{ status: "M", before: "src/pay/x.ts", after: "src/pay/x.ts", hunks: [{ newStart: 1, newCount: 1 }] }],
    ["lint"],
  );
  assert.deepEqual([...reqTouched].sort(), ["check-pay", "lint"]);
});
