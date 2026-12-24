// CP-0062 automatic baseline tightening. Decisions over the reviewed floor, the active overlay on
// `refs/tenet/records:health/baseline.json`, and one admitted default-branch observation; the writer that signs each
// snapshot into `refs/tenet/evidence` (CP-0046) before a records-ref compare-and-swap activates it; and recovery of the
// overlay from a signed snapshot chain. Answers to the open questions follow the unapproved decision brief in PR #153
// (`health-followon-decisions.md`, CP-0062 §§1–5); each is isolated and named below.
import { setTimeout as delay } from "node:timers/promises";
import { jcs, sha256 } from "../core/hash.js";
import { validate } from "../core/schema.js";
import { signReceipt, verifyReceipt, type ReceiptKey, type SignedReceipt } from "../core/sign.js";
import type { HealthBaseline } from "../types/generated.js";
import { keepEvidence } from "./evidence.js";
import { rational } from "./health.js";
import type { RecordsStore } from "./records.js";

type FloorEntry = HealthBaseline["entries"][string] & { reset_seq?: number };
/** One overlay entry: the floor identity it tightens, its epoch, and its current limit (#153 CP-0062 §1). */
export type OverlayEntry = FloorEntry & { reset_seq: number };
export type Overlay = {
  schema_version: 1;
  main_commit: string;
  floor_sha256: string;
  health_basis_digest: string;
  snapshot_sha256: string;
  entries: Record<string, OverlayEntry>;
};
/** The unsigned receipt body, bound to one repository (#153 CP-0062 §1). */
export type Snapshot = Omit<Overlay, "snapshot_sha256"> & {
  repository: string;
  predecessor_sha256: string | null;
};

/** The universal gates every write path checks, retries for the same commit included (#153 CP-0062 §5). */
export type TightenGates = {
  protected_tip: boolean;
  policy_resolved: boolean;
  evidence_proved: boolean;
  run_complete: boolean;
  waived: boolean;
};
/** One indicator observation from an admitted default-branch run. */
export type Observation = {
  status: "holding" | "improved" | "regressed" | "unknown" | "not-applicable" | "waived";
  mode: "observe" | "advise" | "enforce";
  kind: "scalar" | "finding_set";
  scope: "area" | "touched_files" | "touched_lines";
  direction?: "up" | "down";
  identity: Pick<FloorEntry, "tool" | "tool_version" | "config_digest" | "scope_digest">;
  limits: { value?: number; numerator?: number; denominator?: number; allowed_counts?: Record<string, number> };
};
export type Admitted = {
  repository: string;
  main_commit: string;
  /** The records tip and snapshot the observation was computed against. */
  records_tip: string | null;
  predecessor_sha256: string | null;
  gates: TightenGates;
  /** Waiver expiry instants by waiver ID, part of the semantic basis (#153 CP-0062 §4). */
  expiries?: Record<string, string>;
  observations: Record<string, Observation>;
};

export type TightenReason =
  | "ineligible" | "stale-predecessor" | "invalid-predecessor" | "epoch-not-bumped" | "stale-epoch" | "allowance-rise" | "unknown-key";
export type TightenRefusal = {
  status: "refuse";
  /** Registered code; `null` where #153 proposes a code no specification names yet. */
  code: "TN-HEALTH-INCOMPATIBLE" | "TN-HEALTH-CONFIG-CHANGED" | "TN-HEALTH-PROVENANCE" | null;
  reason: string;
  detail: { reason: TightenReason; main_commit: string; records_tip: string | null; key: string | null };
};
export type TightenResult =
  | { status: "unchanged"; reason: "ineligible" | "no-change"; overlay: Overlay | null }
  | { status: "apply"; overlay: Overlay; snapshot: Snapshot; resets: string[] }
  | TightenRefusal;

const digest = /^sha256:[0-9a-f]{64}$/;
const ascii = (a: string, b: string): number => Buffer.compare(Buffer.from(a), Buffer.from(b));
const sorted = <T>(record: Record<string, T>): [string, T][] => Object.entries(record).sort(([a], [b]) => ascii(a, b));
const texts: Record<TightenReason, [TightenRefusal["code"], string]> = {
  ineligible: [null, "observation is not eligible to tighten the baseline"],
  // #153 CP-0062 §5 proposes a new stale-CAS code once retries are exhausted; the caller re-reads and recomputes first.
  "stale-predecessor": [null, "stale predecessor"],
  "invalid-predecessor": ["TN-HEALTH-PROVENANCE", "invalid-predecessor"],
  "epoch-not-bumped": ["TN-HEALTH-CONFIG-CHANGED", "reset_seq not bumped"],
  "stale-epoch": [null, "observation predates the current reset epoch"],
  "allowance-rise": ["TN-HEALTH-INCOMPATIBLE", "sibling-key expansion"],
  "unknown-key": ["TN-HEALTH-INCOMPATIBLE", "observation names a key the floor does not define"],
};

function refuse(admitted: Admitted, reason: TightenReason, key: string | null = null): TightenRefusal {
  const [code, text] = texts[reason];
  return { status: "refuse", code, reason: text,
    detail: { reason, main_commit: admitted.main_commit, records_tip: admitted.records_tip, key } };
}

/** The `canTighten` gates (#153 CP-0062 §5): every gate, every write path. */
export function canTighten(gates: TightenGates, observation?: Observation): boolean {
  const base = gates.protected_tip && gates.policy_resolved && gates.evidence_proved && gates.run_complete && !gates.waived;
  if (!observation) return base;
  // Area scalars and area or touched-file finding sets, observed holding or improved under enforce.
  const shape = observation.kind === "scalar" ? observation.scope === "area" : observation.scope !== "touched_lines";
  return base && shape && observation.mode === "enforce" && (observation.status === "holding" || observation.status === "improved");
}

function gcd(a: bigint, b: bigint): bigint {
  let [x, y] = [a < 0n ? -a : a, b];
  while (y) [x, y] = [y, x % y];
  return x || 1n;
}

/** Reduced rational limit with decimal-string terms, or positive per-fingerprint allowances (#153 CP-0062 §4). */
function semanticLimit(entry: FloorEntry): unknown {
  if (entry.kind === "finding_set") {
    return { allowed_counts: Object.fromEntries(sorted(entry.allowed_counts).filter(([, count]) => count > 0)) };
  }
  const value = rational(entry);
  if (!value) return null;
  const divisor = gcd(value[0], value[1]);
  return { numerator: String(value[0] / divisor), denominator: String(value[1] / divisor) };
}

/** `health_basis_digest`: RFC 8785 `{limits, expiries}` only; epochs, chain, commits and run metadata stay outside. */
export function healthBasisDigest(entries: Record<string, FloorEntry>, expiries: Record<string, string> = {}): string {
  const limits = Object.fromEntries(sorted(entries).map(([key, entry]) => [key, semanticLimit(entry)]));
  return "sha256:" + sha256(jcs({ limits, expiries: Object.fromEntries(sorted(expiries)) }));
}

export function snapshotId(snapshot: Snapshot): string {
  return "health-baseline-" + sha256(jcs(snapshot));
}

/** The signed receipt for one snapshot: the body plus its ID and subject digest. */
export function snapshotReceipt(snapshot: Snapshot) {
  const subject = { repository: snapshot.repository, commit: snapshot.main_commit };
  return { ...snapshot, id: snapshotId(snapshot), subject_digest: `sha256:${sha256(jcs(subject))}` };
}

/** Digest of the complete canonical unsigned receipt, including its ID and subject digest. */
export function snapshotDigest(snapshot: Snapshot): string {
  return "sha256:" + sha256(jcs(snapshotReceipt(snapshot)));
}

const sameIdentity = (a: Observation["identity"], b: FloorEntry): boolean =>
  a.tool === b.tool && a.tool_version === b.tool_version && a.config_digest === b.config_digest && a.scope_digest === b.scope_digest;

/** Tighten one entry, or name why the observation cannot apply to it. */
function tightenEntry(current: OverlayEntry, observation: Observation): OverlayEntry | TightenReason {
  if (observation.kind !== current.kind) return "unknown-key";
  if (current.kind === "finding_set") {
    const proposed = observation.limits.allowed_counts ?? {};
    // Same-epoch allowances only fall; an omitted fingerprint keeps its sibling limit.
    if (Object.entries(proposed).some(([fp, count]) => count > (current.allowed_counts[fp] ?? 0))) return "allowance-rise";
    const allowed_counts = Object.fromEntries(sorted(current.allowed_counts)
      .map(([fp, count]) => [fp, Math.min(count, proposed[fp] ?? count)]));
    return { ...current, allowed_counts };
  }
  const value = rational(observation.limits);
  const floor = rational(current);
  if (!value || !floor) return "unknown-key";
  const better = (observation.direction === "down" ? -1n : 1n) * (value[0] * floor[1] - floor[0] * value[1]) > 0n;
  if (!better) return current;
  const { value: _value, numerator: _numerator, denominator: _denominator, ...rest } = current;
  return { ...rest, ...(observation.limits.numerator !== undefined && observation.limits.denominator !== undefined
    ? { numerator: observation.limits.numerator, denominator: observation.limits.denominator }
    : { value: observation.limits.value as number }) };
}

/**
 * Decide one write: `unchanged`, `apply` with the next overlay and its snapshot, or a refusal that keeps the overlay.
 * The writer compares `admitted.records_tip` with the records ref and the floor digest in one CAS; on loss it
 * re-reads and calls this again (#153 CP-0062 §5).
 */
export function tightenHealthBaseline(committedFloor: { sha256: string; baseline: HealthBaseline },
  currentOverlay: Overlay | null, admitted: Admitted): TightenResult {
  if (admitted.predecessor_sha256 !== null && !digest.test(admitted.predecessor_sha256)) return refuse(admitted, "invalid-predecessor");
  // The observation must be computed against the active snapshot; a newer one means re-read and recompute.
  // A changed floor does not discard the overlay: each key's epoch decides whether the floor replaces it (§2).
  const active = currentOverlay;
  if (admitted.predecessor_sha256 !== (active?.snapshot_sha256 ?? null)) return refuse(admitted, "stale-predecessor");
  // Advice alone starts and changes nothing.
  if (!canTighten(admitted.gates) || !Object.values(admitted.observations).some(({ mode }) => mode === "enforce")) {
    return { status: "unchanged", reason: "ineligible", overlay: currentOverlay };
  }
  const floor = committedFloor.baseline.entries as Record<string, FloorEntry>;
  // A key this floor does not mention stays as it is: only an approved reset could remove it, and that is not built.
  const entries: Record<string, OverlayEntry> = { ...active?.entries };
  const resets: string[] = [];
  for (const [key, entry] of sorted(floor)) {
    const floorSeq = entry.reset_seq ?? 0;
    const prior = active?.entries[key];
    // A reviewed floor older than the active epoch belongs to a late run: it must not tighten across a reset.
    if (prior && prior.reset_seq > floorSeq) return refuse(admitted, "stale-epoch", key);
    // A higher authorized floor epoch replaces the lagging overlay entry; the overlay may miss eligible runs.
    if (!prior) {
      entries[key] = { ...entry, reset_seq: floorSeq };
    } else if (prior.reset_seq < floorSeq) {
      entries[key] = { ...entry, reset_seq: floorSeq };
      resets.push(key);
    } else {
      entries[key] = prior;
    }
  }
  for (const [key, observation] of sorted(admitted.observations)) {
    const current = entries[key];
    if (!current) return refuse(admitted, "unknown-key", key);
    if (!canTighten(admitted.gates, observation)) continue;
    if (!sameIdentity(observation.identity, current)) return refuse(admitted, "epoch-not-bumped", key);
    const next = tightenEntry(current, observation);
    if (next === "allowance-rise" && current.kind === "finding_set") {
      const proposed = observation.limits.allowed_counts ?? {};
      const fp = sorted(proposed).find(([name, count]) => count > (current.allowed_counts[name] ?? 0))?.[0] ?? null;
      return refuse(admitted, next, fp === null ? key : `${key}/${fp}`);
    }
    if (typeof next === "string") return refuse(admitted, next, key);
    entries[key] = next;
  }
  const health_basis_digest = healthBasisDigest(entries, admitted.expiries);
  if (active && jcs(active.entries) === jcs(entries) && active.health_basis_digest === health_basis_digest) {
    return { status: "unchanged", reason: "no-change", overlay: active };
  }
  const snapshot: Snapshot = { schema_version: 1, repository: admitted.repository, main_commit: admitted.main_commit,
    floor_sha256: committedFloor.sha256,
    health_basis_digest, entries, predecessor_sha256: active?.snapshot_sha256 ?? null };
  const { repository: _repository, predecessor_sha256: _predecessor, ...payload } = snapshot;
  return { status: "apply", overlay: { ...payload, snapshot_sha256: snapshotDigest(snapshot) }, snapshot, resets };
}

export type SignedSnapshot = { snapshot: Snapshot; snapshot_sha256: string };
export type RecoveryResult =
  | { status: "recovered"; overlay: Overlay | null; chain: string[] }
  | { status: "unknown"; code: "TN-HEALTH-PROVENANCE"; reason: string;
      detail: { reason: "invalid-snapshot" | "missing-predecessor"; anchor: string | null; snapshot_sha256s: string[] } }
  | { status: "refuse"; code: "TN-HEALTH-PROVENANCE" | null; reason: string;
      detail: { reason: "invalid-predecessor" | "recovery-conflict";
        anchor: string | null; snapshot_sha256s: string[] } };

/** Every limit in `next` is at least as tight as in `previous`, epoch by epoch. */
function monotonic(previous: Record<string, OverlayEntry>, next: Record<string, OverlayEntry>, direction: (key: string) => "up" | "down"): boolean {
  return Object.entries(previous).every(([key, entry]) => {
    const later = next[key];
    if (!later) return false;
    if (later.reset_seq !== entry.reset_seq) return later.reset_seq > entry.reset_seq;
    if (entry.kind === "finding_set" && later.kind === "finding_set") {
      return Object.entries(later.allowed_counts).every(([fp, count]) => count <= (entry.allowed_counts[fp] ?? 0));
    }
    if (entry.kind !== "scalar" || later.kind !== "scalar") return false;
    const a = rational(entry);
    const b = rational(later);
    return !!a && !!b && (direction(key) === "down" ? -1n : 1n) * (b[0] * a[1] - a[0] * b[1]) >= 0n;
  });
}

/**
 * Rebuild the overlay from the unique verified chain that continues `anchor` (the active snapshot, or null for the
 * reviewed-floor bootstrap). `verify` checks a snapshot's signature, signer, policy and approvals; it is CP-0046's.
 * Multiple eligible children refuse and keep the overlay (#153 CP-0062 §3).
 */
export function recoverHealthBaseline(committedFloor: { sha256: string; baseline: HealthBaseline }, anchor: Overlay | null,
  signedSnapshots: readonly SignedSnapshot[], verify: (item: SignedSnapshot) => boolean,
  direction: (key: string) => "up" | "down" = () => "up"): RecoveryResult {
  const fail = (reason: Extract<RecoveryResult, { status: "refuse" }>["detail"]["reason"], ids: string[], text: string,
    code: "TN-HEALTH-PROVENANCE" | null = "TN-HEALTH-PROVENANCE"): RecoveryResult =>
    ({ status: "refuse", code, reason: text, detail: { reason, anchor: anchor?.snapshot_sha256 ?? null, snapshot_sha256s: ids.sort(ascii) } });
  const malformed = signedSnapshots.filter(({ snapshot }) => snapshot.predecessor_sha256 !== null && !digest.test(snapshot.predecessor_sha256));
  if (malformed.length) return fail("invalid-predecessor", malformed.map(({ snapshot_sha256 }) => snapshot_sha256), "invalid-predecessor");
  const forged = signedSnapshots.filter((item) => item.snapshot_sha256 !== snapshotDigest(item.snapshot) || !verify(item));
  if (forged.length) return {
    status: "unknown", code: "TN-HEALTH-PROVENANCE", reason: "snapshot is not verified",
    detail: { reason: "invalid-snapshot", anchor: anchor?.snapshot_sha256 ?? null,
      snapshot_sha256s: forged.map(({ snapshot_sha256 }) => snapshot_sha256).sort(ascii) },
  };
  const known = new Set(signedSnapshots.map(({ snapshot_sha256 }) => snapshot_sha256));
  const dangling = signedSnapshots.filter(({ snapshot }) => snapshot.predecessor_sha256 !== null &&
    snapshot.predecessor_sha256 !== anchor?.snapshot_sha256 && !known.has(snapshot.predecessor_sha256));
  if (dangling.length) return {
    status: "unknown", code: "TN-HEALTH-PROVENANCE", reason: "missing predecessor",
    detail: { reason: "missing-predecessor", anchor: anchor?.snapshot_sha256 ?? null,
      snapshot_sha256s: dangling.map(({ snapshot_sha256 }) => snapshot_sha256).sort(ascii) },
  };
  let tip: string | null = anchor?.snapshot_sha256 ?? null;
  let entries: Record<string, OverlayEntry> = anchor?.entries ?? Object.fromEntries(sorted(committedFloor.baseline.entries as Record<string, FloorEntry>)
    .map(([key, entry]) => [key, { ...entry, reset_seq: entry.reset_seq ?? 0 }]));
  let overlay = anchor;
  const chain: string[] = [];
  for (;;) {
    const children = signedSnapshots.filter(({ snapshot }) => snapshot.predecessor_sha256 === tip &&
      snapshot.floor_sha256 === committedFloor.sha256 && monotonic(entries, snapshot.entries, direction));
    if (children.length > 1) {
      // #153 CP-0062 §3 proposes a new recovery-conflict code; no specification names it yet.
      return fail("recovery-conflict", children.map(({ snapshot_sha256 }) => snapshot_sha256),
        `multiple signed health baseline snapshots continue predecessor ${tip ?? "the reviewed floor"}`, null);
    }
    const [next] = children;
    if (!next) return { status: "recovered", overlay, chain };
    const { repository: _repository, predecessor_sha256: _predecessor, ...payload } = next.snapshot;
    overlay = { ...payload, snapshot_sha256: next.snapshot_sha256 };
    entries = next.snapshot.entries;
    tip = next.snapshot_sha256;
    chain.push(tip);
  }
}

/** The records path of the active overlay (#153 CP-0062 §1). */
export const overlayPath = "health/baseline.json";

/**
 * The `verify` callback for recovery: the receipt must hold exactly the snapshot payload plus its ID and subject,
 * its repository must match, its digest must hash the complete unsigned receipt, and its CP-0046 signature must verify.
 */
export function verifySnapshotReceipt(key: ReceiptKey, repository: string) {
  return (item: SignedSnapshot & { signed?: SignedReceipt }): boolean => {
    if (!item.signed) return false;
    const expected = snapshotReceipt(item.snapshot);
    return item.snapshot.repository === repository && jcs(item.signed.receipt) === jcs(expected) &&
      snapshotDigest(item.snapshot) === item.snapshot_sha256 &&
      verifyReceipt({ receipt: item.signed.receipt, envelope: item.signed.envelope, key }).valid;
  };
}

export type KeepBaselineResult =
  | { status: "unchanged"; reason: "ineligible" | "no-change" }
  | { status: "applied"; overlay: Overlay; attempts: number }
  | { status: "refused"; refusal: TightenRefusal | { reason: "cas-stale" | "unsigned" | "evidence-not-kept" | "invalid-overlay"; code: null } };

export function readOverlay(raw: string | undefined): Overlay | null | "invalid" {
  if (raw === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return validate("health-overlay", parsed).ok ? parsed as Overlay : "invalid";
  } catch { return "invalid"; }
}

/**
 * The writer: read the records tip and active overlay, decide, sign the next snapshot and keep it in the evidence
 * store, then activate it with one compare-and-swap on the records ref. A lost swap re-reads and recomputes, at most
 * eight retries (#153 CP-0062 §5). Only a successful swap activates an overlay (§1); refusals keep it.
 */
export async function keepHealthBaseline(input: {
  records: RecordsStore;
  evidence: RecordsStore;
  key: ReceiptKey;
  repository: string;
  floor: { sha256: string; baseline: HealthBaseline };
  admitted: Omit<Admitted, "records_tip" | "predecessor_sha256" | "repository">;
  wait?: () => Promise<unknown>;
}): Promise<KeepBaselineResult> {
  const wait = input.wait ?? (() => delay(500 + Math.floor(Math.random() * 2501)));
  for (let retry = 0; retry <= 8; retry += 1) {
    const read = await input.records.read([overlayPath]);
    const current = readOverlay(read.files[overlayPath]);
    // A damaged overlay is never overwritten by a tighten; recovery from signed snapshots restores it.
    if (current === "invalid") return { status: "refused", refusal: { reason: "invalid-overlay", code: null } };
    const decision = tightenHealthBaseline(input.floor, current, { ...input.admitted, records_tip: read.tip,
      predecessor_sha256: current?.snapshot_sha256 ?? null, repository: input.repository });
    if (decision.status === "refuse") return { status: "refused", refusal: decision };
    if (decision.status === "unchanged") return { status: "unchanged", reason: decision.reason };
    let signed: SignedReceipt;
    try {
      signed = signReceipt(snapshotReceipt(decision.snapshot), input.key);
    } catch {
      return { status: "refused", refusal: { reason: "unsigned", code: null } };
    }
    const kept = await keepEvidence(input.evidence, signed, input.wait).catch(() => false);
    if (!kept) return { status: "refused", refusal: { reason: "evidence-not-kept", code: null } };
    if (await input.records.write(read, { [overlayPath]: `${jcs(decision.overlay)}
` },
      `tenet: health baseline ${decision.overlay.snapshot_sha256}`)) {
      return { status: "applied", overlay: decision.overlay, attempts: retry + 1 };
    }
    if (retry < 8) await wait();
  }
  // #153 CP-0062 §5 proposes a new stale-CAS code here; no specification names it yet.
  return { status: "refused", refusal: { reason: "cas-stale", code: null } };
}
