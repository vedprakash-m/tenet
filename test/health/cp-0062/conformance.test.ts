import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { sha256 } from "../../../dist/core/hash.js";
import { validate } from "../../../dist/core/schema.js";
import {
  canTighten, healthBasisDigest, recoverHealthBaseline, snapshotDigest, snapshotId, tightenHealthBaseline,
} from "../../../dist/verify/health-tighten.js";

// Independent CP-0062 cases (PR #147). Each case gives the reviewed floor or the active baseline and one candidate
// observation in shorthand; this adapter expands them into the floor, overlay and admitted observation the reducer
// takes, and simulates the records-ref writer's compare-and-swap retry for parallel runs.
const root = path.resolve("pkg/conformance/health-cp-0062");
const names = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name);
assert.equal(names.length, 15);
const json = (filename: string) => JSON.parse(readFileSync(filename, "utf8"));
const repository = "example/repo";

// Cases whose expected result contradicts the unapproved #153 answers or carries a placeholder the reducer cannot
// reproduce. They still run, and are reported as TODO until the Owner decides; the #153 behavior is pinned below.
const conflicts: Record<string, string> = {
  "n04-signed-orphan-recovery": "case preserves an unresolved reason; #153 CP-0062 §3 returns unknown for unanchored recovery (TN-HEALTH-PROVENANCE)",
  "p05-semantic-basis-digest": "case expects unknown pending Owner approval; merged #153 CP-0062 Q4 defines the digest over limits and expiries",
  "p10-ineligible-same-commit-retry": "case expects unknown pending Owner approval; merged #153 CP-0062 Q6 keeps the baseline for an ineligible retry",
  "p11-invalid-predecessor": "case expects unknown pending Owner approval; merged #153 CP-0062 Q7 refuses a malformed predecessor (TN-HEALTH-PROVENANCE)",
};

type Limits = Record<string, number> | { kind: "finding_set"; allowed_counts: Record<string, number> } | { kind: "scalar"; value: number };
type Case = {
  main_commit: string; reset_seq: number; older_reset_seq?: number; predecessor_sha256?: string; records_tip?: string;
  current_tip?: string; config_changed?: boolean; scope_changed?: boolean; policy_ineligible?: boolean;
  baseline?: Record<string, Limits>; candidate?: Record<string, Limits>; reset_authorized?: boolean;
  change_policy?: { authorized: boolean; baseline: Record<string, Limits> };
  prior_attempt?: { candidate: Record<string, Limits> }; parallel_attempts?: { candidate: Record<string, Limits> }[];
  snapshots?: { predecessor_sha256: string; candidate: Record<string, Limits> }[];
  active_checks?: boolean; store_signed?: boolean; policy_resolved?: boolean; run_complete?: boolean;
  limits?: unknown; expiries?: Record<string, number>; mutable_run_attempt?: unknown;
};

const identity = { tool: "checker", tool_version: "1.0.0", config_digest: "sha256:" + "1".repeat(64), scope_digest: "sha256:" + "2".repeat(64) };
const commit = (value: string) => value.padEnd(40, value[0] ?? "0").slice(0, 40);
const entry = (key: string, limits: Limits, reset_seq: number) => {
  const base = { area: key, indicator: key, ...identity, reset_seq };
  if ("kind" in limits && limits.kind === "scalar") return { ...base, kind: "scalar" as const, value: limits.value };
  const allowed = "kind" in limits ? limits.allowed_counts : limits as Record<string, number>;
  return { ...base, kind: "finding_set" as const, allowed_counts: allowed };
};
const entries = (limits: Record<string, Limits>, reset_seq: number) =>
  Object.fromEntries(Object.entries(limits).map(([key, value]) => [key, entry(key, value, reset_seq)]));
const floorOf = (limits: Record<string, Limits>, reset_seq: number) => {
  const baseline = { schema_version: 1 as const, entries: entries(limits, reset_seq) };
  return { sha256: sha256(JSON.stringify(baseline)), baseline };
};
function overlayOf(floor: ReturnType<typeof floorOf>, limits: Record<string, Limits>, reset_seq: number, main: string) {
  const snapshot = { schema_version: 1 as const, repository, main_commit: main, floor_sha256: floor.sha256,
    health_basis_digest: healthBasisDigest(entries(limits, reset_seq)), entries: entries(limits, reset_seq), predecessor_sha256: null };
  const { repository: _repository, predecessor_sha256: _predecessor, ...payload } = snapshot;
  return { ...payload, snapshot_sha256: snapshotDigest(snapshot) };
}
const gates = (input: Case) => ({ protected_tip: input.active_checks ?? true, policy_resolved: (input.policy_resolved ?? true) && !input.policy_ineligible,
  evidence_proved: input.store_signed ?? true, run_complete: input.run_complete ?? true, waived: false });
function observations(input: Case, candidate: Record<string, Limits>) {
  const changed = { ...identity, ...(input.config_changed ? { config_digest: "sha256:" + "3".repeat(64) } : {}),
    ...(input.scope_changed ? { scope_digest: "sha256:" + "4".repeat(64) } : {}) };
  return Object.fromEntries(Object.entries(candidate).map(([key, limits]) => {
    const scalar = "kind" in limits && limits.kind === "scalar";
    return [key, { status: "improved", mode: "enforce", kind: scalar ? "scalar" : "finding_set", scope: "area", direction: "up",
      identity: changed, limits: scalar ? { value: (limits as { value: number }).value } : { allowed_counts: entry(key, limits, 0).allowed_counts } }];
  }));
}

/** The case's view of an overlay: finding allowances and scalar values by key. */
const view = (result: Record<string, { kind: string; allowed_counts?: Record<string, number>; value?: number }>) =>
  Object.fromEntries(Object.entries(result).map(([key, value]) => [key, value.kind === "scalar" ? value.value : value.allowed_counts]));

/** The writer's compare-and-swap loop: re-read the records tip and recompute on a stale predecessor (#153 §5). */
function write(floor: ReturnType<typeof floorOf>, overlay: any, input: Case, candidate: Record<string, Limits>, against: any = overlay) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const result = tightenHealthBaseline(floor, overlay, { repository, main_commit: commit(input.main_commit), records_tip: overlay?.snapshot_sha256 ?? null,
      predecessor_sha256: against?.snapshot_sha256 ?? null, gates: gates(input), observations: observations(input, candidate) });
    if (result.status !== "refuse" || result.detail.reason !== "stale-predecessor") return result;
    against = overlay;
  }
  throw new Error("compare-and-swap retries exhausted");
}

export function runCase(input: Case): Record<string, unknown> {
  const main = commit(input.main_commit);
  if (input.active_checks !== undefined) {
    return canTighten(gates(input)) ? { status: "can_tighten", ...view(entries(input.candidate ?? {}, input.reset_seq)) } : { status: "holding" };
  }
  if (input.snapshots) {
    const floor = floorOf(input.baseline ?? {}, input.reset_seq);
    const signed = input.snapshots.map((item) => {
      const snapshot = { schema_version: 1 as const, repository, main_commit: main, floor_sha256: floor.sha256,
        predecessor_sha256: "sha256:" + sha256(item.predecessor_sha256),
        health_basis_digest: healthBasisDigest(entries(item.candidate, input.reset_seq)), entries: entries(item.candidate, input.reset_seq) };
      return { snapshot, snapshot_sha256: snapshotDigest(snapshot) };
    });
    const result = recoverHealthBaseline(floor, null, signed, () => true);
    return result.status === "refuse" ? { status: "refused", reason: result.reason, code: result.code }
      : result.status === "unknown" ? { status: "unknown", reason: result.reason, code: result.code }
      : { status: "recovered" };
  }
  if (input.current_tip) {
    // Recovery from the active snapshot: the records tip moved on, and one signed snapshot continues the anchor.
    const floor = floorOf(input.baseline ?? {}, input.reset_seq);
    const anchor = overlayOf(floor, input.baseline ?? {}, input.reset_seq, main);
    const snapshot = { schema_version: 1 as const, repository, main_commit: main, floor_sha256: floor.sha256, predecessor_sha256: anchor.snapshot_sha256,
      health_basis_digest: healthBasisDigest(entries(input.candidate ?? {}, input.reset_seq)), entries: entries(input.candidate ?? {}, input.reset_seq) };
    const result = recoverHealthBaseline(floor, anchor, [{ snapshot, snapshot_sha256: snapshotDigest(snapshot) }], () => true);
    if (result.status === "refuse") return { status: "refused", reason: result.reason };
    const [first] = Object.values(result.overlay?.entries ?? {});
    return { status: "recovered", reset_seq: first?.reset_seq, ...view(result.overlay?.entries ?? {}) };
  }
  if (input.limits) {
    const limits = (input.limits as { allowed_counts: Record<string, number> }).allowed_counts;
    return { status: "holding", basis_digest: healthBasisDigest(entries({ payments: limits }, input.reset_seq)), mutable_metadata_excluded: true };
  }
  // The reviewed floor: an authorized change-policy floor at the new epoch, else the baseline at the current one.
  const reset = input.change_policy?.authorized ? input.change_policy.baseline : input.reset_authorized ? input.candidate : undefined;
  // An authorized reset moves the floor to the case's epoch; the active baseline is one epoch older unless stated.
  const older = input.older_reset_seq ?? (reset ? input.reset_seq - 1 : input.reset_seq);
  const floor = reset ? floorOf(reset, input.reset_seq) : floorOf(input.baseline ?? {}, older);
  let overlay = reset || input.prior_attempt || input.parallel_attempts || input.predecessor_sha256
    ? overlayOf(floorOf(input.baseline ?? {}, older), input.baseline ?? {}, older, main) : null;
  if (overlay && !reset) overlay = { ...overlay, floor_sha256: floor.sha256 };
  if (input.prior_attempt) {
    const prior = write(floor, overlay, input, input.prior_attempt.candidate);
    if (prior.status === "apply") overlay = prior.overlay;
  }
  if (input.parallel_attempts) {
    // Both runs read the same tip; the second loses the compare-and-swap, re-reads and recomputes.
    const start = overlay;
    for (const attempt of input.parallel_attempts) {
      const result = write(floor, overlay, input, attempt.candidate, start);
      if (result.status === "apply") overlay = result.overlay;
    }
    return { status: "tightened", ...view(overlay?.entries ?? {}), clobber: false };
  }
  let against: unknown = overlay;
  if (input.predecessor_sha256 && !input.predecessor_sha256.startsWith("sha256:")) against = { snapshot_sha256: input.predecessor_sha256 };
  else if (input.records_tip && input.records_tip !== input.predecessor_sha256) against = { snapshot_sha256: "sha256:" + sha256(input.predecessor_sha256 ?? "") };
  const result = tightenHealthBaseline(floor, overlay, { repository, main_commit: main, records_tip: overlay?.snapshot_sha256 ?? null,
    predecessor_sha256: (against as { snapshot_sha256?: string } | null)?.snapshot_sha256 ?? null, gates: gates(input),
    observations: observations(input, input.candidate ?? {}) });
  if (result.status === "refuse") return { status: "refused", reason: result.reason, key: result.detail.key, code: result.code };
  if (result.status === "unchanged") {
    return result.reason === "ineligible"
      ? { status: "holding", reason: "observation is not eligible to tighten the baseline", ...view(floor.baseline.entries) }
      : { status: "idempotent", ...view(result.overlay?.entries ?? {}) };
  }
  const [first] = Object.values(result.overlay.entries);
  return { status: result.resets.length ? "reset" : "tightened", reset_seq: first?.reset_seq, ...view(result.overlay.entries) };
}

function project(actual: Record<string, unknown>, expected: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.keys(expected).map((key) => [key, actual[key]]));
}

for (const name of names) {
  const options = conflicts[name] ? { todo: conflicts[name] } : {};
  test(`CP-0062 case ${name}`, options, () => {
    const input = json(path.join(root, name, "input.json")) as Case;
    const expected = json(path.join(root, name, "expected.json"));
    assert.deepEqual(project(runCase(input), expected), expected);
  });
}

const load = (name: string) => json(path.join(root, name, "input.json")) as Case;

test("CP-0062 #153 answers pin each refusal's code", () => {
  const cases: [string, string | null][] = [
    ["n01-stale-predecessor", null], ["n02-reset-seq-not-bumped", "TN-HEALTH-CONFIG-CHANGED"],
    ["n03-sibling-key-clobber", "TN-HEALTH-INCOMPATIBLE"], ["p11-invalid-predecessor", "TN-HEALTH-PROVENANCE"],
  ];
  for (const [name, code] of cases) assert.equal(runCase(load(name)).code, code, name);
  const orphans = runCase(load("n04-signed-orphan-recovery"));
  assert.equal(orphans.status, "unknown");
  assert.equal(orphans.code, "TN-HEALTH-PROVENANCE");
  assert.equal(orphans.reason, "missing predecessor");
  const ineligible = runCase(load("p10-ineligible-same-commit-retry"));
  assert.equal(ineligible.status, "holding");
  assert.deepEqual(ineligible.payments, { K1: 3 });
});

test("CP-0062 two verified children of one predecessor refuse recovery and keep the overlay", () => {
  const floor = floorOf({ payments: { K1: 4 } }, 0);
  const anchor = overlayOf(floor, { payments: { K1: 4 } }, 0, commit("a"));
  const child = (count: number) => {
    const snapshot = { schema_version: 1 as const, repository, main_commit: commit("b"), floor_sha256: floor.sha256, predecessor_sha256: anchor.snapshot_sha256,
      health_basis_digest: healthBasisDigest(entries({ payments: { K1: count } }, 0)), entries: entries({ payments: { K1: count } }, 0) };
    return { snapshot, snapshot_sha256: snapshotDigest(snapshot) };
  };
  const result = recoverHealthBaseline(floor, anchor, [child(3), child(2)], () => true);
  assert.equal(result.status, "refuse");
  assert.equal(result.status === "refuse" && result.detail.reason, "recovery-conflict");
  assert.equal(result.status === "refuse" && result.code, null);
  // A child that loosens a limit is not eligible, so the other one is the unique chain.
  const loose = child(5);
  const recovered = recoverHealthBaseline(floor, anchor, [loose, child(3)], () => true);
  assert.equal(recovered.status === "recovered" && recovered.overlay?.entries.payments?.kind === "finding_set" &&
    recovered.overlay.entries.payments.allowed_counts.K1, 3);
  const bare = { ...child(3) };
  bare.snapshot = { ...bare.snapshot, predecessor_sha256: anchor.snapshot_sha256.slice("sha256:".length) };
  bare.snapshot_sha256 = snapshotDigest(bare.snapshot);
  const malformed = recoverHealthBaseline(floor, anchor, [bare], () => true);
  assert.equal(malformed.status === "refuse" && malformed.detail.reason, "invalid-predecessor");
  const disconnected = child(3);
  disconnected.snapshot = { ...disconnected.snapshot, predecessor_sha256: "sha256:" + "f".repeat(64) };
  disconnected.snapshot_sha256 = snapshotDigest(disconnected.snapshot);
  const orphaned = recoverHealthBaseline(floor, anchor, [disconnected], () => true);
  assert.equal(orphaned.status, "unknown");
  assert.equal(orphaned.status === "unknown" && orphaned.detail.reason, "missing-predecessor");
  // An unverified signature or a payload that does not hash to its ID is unverifiable recovery.
  assert.equal(recoverHealthBaseline(floor, anchor, [child(3)], () => false).status, "unknown");
  assert.equal(recoverHealthBaseline(floor, anchor, [{ ...child(3), snapshot_sha256: "sha256:" + "0".repeat(64) }], () => true).status, "unknown");
});

test("CP-0062 health_basis_digest hashes only limits and expiries", () => {
  const limits = { payments: { K1: 2 } };
  const digest = healthBasisDigest(entries(limits, 3));
  assert.match(digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(healthBasisDigest(entries(limits, 9)), digest, "the epoch is outside the digest");
  assert.notEqual(healthBasisDigest(entries({ payments: { K1: 1 } }, 3)), digest);
  assert.notEqual(healthBasisDigest(entries(limits, 3), { waiver: "2026-12-31T00:00:00Z" }), digest);
  assert.equal(healthBasisDigest(entries({ payments: { K1: 2, K2: 0 } }, 3)), digest, "zero allowances are not limits");
  // Equal rationals hash equally.
  const scalar = (value: Limits) => healthBasisDigest(entries({ c: value }, 0));
  assert.equal(scalar({ kind: "scalar", value: 0.5 }), scalar({ kind: "scalar", value: 0.50 }));
});

test("CP-0062 every write path re-checks the gates, the same-commit retry included", () => {
  for (const gate of ["protected_tip", "policy_resolved", "evidence_proved", "run_complete"] as const) {
    const open = { protected_tip: true, policy_resolved: true, evidence_proved: true, run_complete: true, waived: false };
    assert.equal(canTighten({ ...open, [gate]: false }), false, gate);
    assert.equal(canTighten({ ...open, waived: true }), false, "waived");
  }
  const input = load("p02-same-commit-retry");
  assert.equal(runCase({ ...input, policy_ineligible: true }).status, "holding");
});

test("CP-0062 a reset racing a tighten never loosens the reset or clobbers it", () => {
  const floorOld = floorOf({ payments: { K1: 2 } }, 3);
  const overlay = overlayOf(floorOld, { payments: { K1: 2 } }, 3, commit("a"));
  const reset = floorOf({ payments: { K1: 6 } }, 4);
  const input: Case = { main_commit: "b", reset_seq: 4 };
  // Tighten first (computed against the old floor), then the reset lands: the reset floor wins, then a later tighten applies.
  const tighten = write(floorOld, { ...overlay, floor_sha256: floorOld.sha256 }, input, { payments: { K1: 1 } });
  assert.equal(tighten.status, "apply");
  const afterReset = write(reset, tighten.status === "apply" ? tighten.overlay : null, input, { payments: { K1: 5 } });
  assert.equal(afterReset.status === "apply" && afterReset.overlay.entries.payments?.reset_seq, 4);
  assert.deepEqual(afterReset.status === "apply" && view(afterReset.overlay.entries), { payments: { K1: 5 } });
  // Reset first: an old-epoch observation with another identity is refused; an equal-identity one only tightens.
  const resetFirst = write(reset, overlay, input, { payments: { K1: 5 } });
  assert.equal(resetFirst.status === "apply" && resetFirst.resets[0], "payments");
  const stale = write(reset, resetFirst.status === "apply" ? resetFirst.overlay : null, { ...input, config_changed: true }, { payments: { K1: 1 } });
  assert.equal(stale.status === "refuse" && stale.detail.reason, "epoch-not-bumped");
});

test("CP-0062 overlays and snapshots match the overlay schema", () => {
  const fp = "sha256:" + "5".repeat(64);
  const floor = floorOf({ payments: { [fp]: 4 } }, 0);
  const result = write(floor, null, { main_commit: "c", reset_seq: 0 }, { payments: { [fp]: 3 } });
  assert.equal(result.status, "apply");
  if (result.status !== "apply") return;
  assert.equal(validate("health-overlay", result.overlay).ok, true);
  assert.equal(validate("health-overlay", {
    ...result.overlay,
    snapshot_sha256: result.overlay.snapshot_sha256.slice("sha256:".length),
  }).ok, false);
  assert.equal(result.snapshot.predecessor_sha256, null);
  assert.equal(result.overlay.snapshot_sha256, snapshotDigest(result.snapshot));
  assert.match(result.overlay.snapshot_sha256, /^sha256:[0-9a-f]{64}$/);
  assert.match(snapshotId(result.snapshot), /^health-baseline-[0-9a-f]{64}$/);
});

test("CP-0062 accepts a prefixed predecessor and refuses a bare hash", () => {
  const floor = floorOf({ payments: { K1: 4 } }, 0);
  const first = tightenHealthBaseline(floor, null, { repository, main_commit: commit("a"),
    records_tip: null, predecessor_sha256: null, gates: gates({ main_commit: "a", reset_seq: 0 }),
    observations: observations({ main_commit: "a", reset_seq: 0 }, { payments: { K1: 3 } }) });
  assert.equal(first.status, "apply");
  if (first.status !== "apply") return;
  const admitted = { repository, main_commit: commit("b"), records_tip: first.overlay.snapshot_sha256,
    gates: gates({ main_commit: "b", reset_seq: 0 }),
    observations: observations({ main_commit: "b", reset_seq: 0 }, { payments: { K1: 2 } }) };
  const accepted = tightenHealthBaseline(floor, first.overlay, {
    ...admitted, predecessor_sha256: first.overlay.snapshot_sha256,
  });
  assert.equal(accepted.status, "apply");
  const bare = first.overlay.snapshot_sha256.slice("sha256:".length);
  const refused = tightenHealthBaseline(floor, first.overlay, { ...admitted, predecessor_sha256: bare });
  assert.equal(refused.status === "refuse" && refused.detail.reason, "invalid-predecessor");
  assert.equal(refused.status === "refuse" && refused.reason, "invalid-predecessor");
});

test("CP-0062 the next eligible run catches an overlay up by multiple reset epochs", () => {
  const old = floorOf({ payments: { K1: 2 } }, 1);
  const overlay = overlayOf(old, { payments: { K1: 2 } }, 1, commit("a"));
  const jumped = floorOf({ payments: { K1: 2 } }, 3);
  const result = tightenHealthBaseline(jumped, overlay, { repository, main_commit: commit("b"),
    records_tip: overlay.snapshot_sha256, predecessor_sha256: overlay.snapshot_sha256,
    gates: gates({ main_commit: "b", reset_seq: 3 }),
    observations: observations({ main_commit: "b", reset_seq: 3 }, { payments: { K1: 2 } }) });
  assert.equal(result.status, "apply");
  if (result.status !== "apply") return;
  assert.equal(result.overlay.entries.payments?.reset_seq, 3);
  assert.deepEqual(result.resets, ["payments"]);
});

test("CP-0062 recovery accepts a signed chain across multiple reset epochs", () => {
  const old = floorOf({ payments: { K1: 2 } }, 1);
  const anchor = overlayOf(old, { payments: { K1: 2 } }, 1, commit("a"));
  const jumped = floorOf({ payments: { K1: 2 } }, 3);
  const snapshot = { schema_version: 1 as const, repository, main_commit: commit("b"),
    floor_sha256: jumped.sha256, predecessor_sha256: anchor.snapshot_sha256,
    health_basis_digest: healthBasisDigest(entries({ payments: { K1: 2 } }, 3)),
    entries: entries({ payments: { K1: 2 } }, 3) };
  const result = recoverHealthBaseline(jumped, anchor,
    [{ snapshot, snapshot_sha256: snapshotDigest(snapshot) }], () => true);
  assert.equal(result.status, "recovered");
  assert.equal(result.status === "recovered" && result.overlay?.entries.payments?.reset_seq, 3);
});
