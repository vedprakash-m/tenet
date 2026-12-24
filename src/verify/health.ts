import { jcs, sha256 } from "../core/hash.js";
import { match } from "../policy/index.js";
import { modeRank, ruleMode, type RuleMode } from "../policy/modes.js";
import {
  HealthInputError, isHealthFormat, readHealthReport,
  type FindingsEntry, type HealthEntry, type HealthFinding, type HealthFormat, type HealthReport, type Scalar,
} from "../reports/health.js";
import type { HealthBaseline, TenetYaml } from "../types/generated.js";
import {
  canonicalOccurrences, compareHunks, hunkRange, overlaps, pairHunkFindings, pairedHunksEligible, pairedRefusal,
  type PairedHunk, type PairedHunkMap, type PairedOccurrence, type PairedOutcome,
} from "./health-paired.js";
import { indicatorSlot, PRIMARY_SLOT, reduceHealthReports, type ShardReport } from "./health-matrix.js";
import { admitRunnerReceipt, canonicalEdgeDigest, type SupervisionBinding } from "./health-supervision.js";

type Health = NonNullable<TenetYaml["health"]>;
export type Indicator = Health["indicators"][string];
type Area = { paths: string[]; patterns?: string[]; source: "tenet.yaml" | "codeowners";
  owners: string[]; dependencies?: string[]; digest?: string };
type Check = NonNullable<TenetYaml["checks"]>[string];
type BaselineEntry = HealthBaseline["entries"][string];

export type ReportSlot = {
  check: string;
  format: HealthFormat;
  exitCode: number | null;
  bytes?: Uint8Array;
  inputs?: unknown[];
  configDigest?: string;
  /** CP-0065: the base report and occurrence map carried with the tested report. */
  baseBytes?: Uint8Array;
  pairedHunks?: PairedHunkMap;
  /** CP-0061: the matrix shard and report slot the bundle entry claims, and the selector its job ran. */
  shardId?: string;
  slot?: string;
  selector?: string[];
  repository?: string;
  runId?: string;
  attempt?: number;
  testedCommit?: string;
  baseCommit?: string;
  missingMetadata?: string[];
  runnerReceipt?: unknown;
  supervision?: SupervisionBinding;
  supervisionRejected?: boolean;
  supervisionReason?: string;
};
export type ChangedPath = {
  status: string;
  before?: string;
  after?: string;
  hunks: { newStart: number; newCount: number; oldStart?: number; oldCount?: number }[];
};
export type HealthPolicy = Pick<TenetYaml, "standard" | "level" | "rules" | "checks" | "health" | "owners">;
export type HealthFacts = {
  policy: HealthPolicy;
  areas: ReadonlyMap<string, Area>;
  changes?: ChangedPath[];
  baseline?: HealthBaseline;
  reports: ReportSlot[];
  laneChecks?: string[];
  expectedPaths?: (area: string, indicator: Indicator) => string[];
  /** CP-0065: the compared commits; `diffBase` is the ALG-15 merge base of `target` and `tested`. */
  subject?: { target: string; diffBase: string; tested: string };
};
type Edge = { from_module: string; to_module: string };
type CyclicEdge = Edge & { kind: "cyclic_edge"; rule_id: "r176-cycle"; hint?: string };

export type HealthResult = {
  indicator: string;
  area: string;
  mode: RuleMode;
  mandatory: boolean;
  blocks: boolean;
  gateCredit: number;
  status: "not-applicable" | "unknown" | "holding" | "improved" | "regressed" | "waived";
  code?: string;
  tool?: Check["tool"];
  coverage?: { complete: boolean; analyzed_paths?: string[]; analyzed_modules?: string[] };
  coverage_unverified?: boolean;
  supervision_reason?: string;
  runner_receipt_digest?: string;
  scope_digest?: string;
  excessTotal?: number;
  advisory?: string;
  cyclicEdges?: CyclicEdge[];
  missingMetadata?: readonly string[];
  numerator?: number;
  denominator?: number;
  scope?: "area";
  lowSample?: boolean;
  findingKeys?: string[];
  /** CP-0062: what this run measured, for automatic baseline tightening on the default branch. */
  observed?: { value?: number; numerator?: number; denominator?: number; allowed_counts?: Record<string, number> };
  paired?: Pick<PairedOutcome, "admission" | "matched" | "credited" | "excess" | "paired" | "rename_matched" | "reason" | "detail">;
};

const modes: RuleMode[] = ["observe", "advise", "enforce"];
export const ascii = (a: string, b: string): number => Buffer.compare(Buffer.from(a), Buffer.from(b));
const unique = (items: string[]): string[] => [...new Set(items)].sort(ascii);
const hash = (value: unknown): string => "sha256:" + sha256(jcs(value));
const normalize = (text: string): string => text.replaceAll("\r\n", "\n").replace(/[ \t]+/g, " ");

export function healthAreaSourceDigest(source: Area["source"], area: string, patterns: string[]): string {
  return hash({ source, area, patterns });
}

export function healthScopeDigest(indicator: Indicator, area: Area): string {
  const common = {
    kind: indicator.kind,
    area: indicator.area,
    area_paths: area.paths,
    area_source_digest: area.digest ?? healthAreaSourceDigest(area.source, indicator.area, area.patterns ?? area.paths),
    scope_globs: indicator.scope_globs ?? [],
    exclude_globs: indicator.exclude_globs ?? [],
  };
  return hash(indicator.kind === "scalar" ? { ...common, unit: indicator.unit } : {
    ...common, scope: indicator.scope, rule_scope: indicator.rule_scope, check: indicator.check,
  });
}

export function healthCheckScope(check: string, indicators: readonly Indicator[], areas: ReadonlyMap<string, Area>):
  { scope?: string; conflict?: string } {
  const scopes = new Set(indicators.map((indicator) => healthScopeDigest(indicator,
    areas.get(indicator.area) ?? { paths: [], owners: [], source: "tenet.yaml" })));
  if (scopes.size > 1) return { conflict: `Check ${check} has different scopes; give each scope its own check.` };
  const scope = scopes.values().next().value;
  return scope ? { scope } : {};
}

export function protectedHealthCheck(check: Check | undefined,
  slots: readonly Pick<ReportSlot, "runnerReceipt" | "missingMetadata">[]): boolean {
  return check?.tool?.name.toLowerCase() === "tenet" || slots.some((slot) =>
    slot.runnerReceipt !== undefined || slot.missingMetadata?.includes("runner_receipt") === true);
}

export function enforceHealthScope(parent: Indicator, child: Pick<Indicator, "scope_globs" | "exclude_globs">): void {
  if (child.scope_globs?.length && !parent.scope_globs.every((glob) => child.scope_globs.includes(glob)) ||
      child.exclude_globs?.some((glob) => !parent.exclude_globs.includes(glob)) ||
      child.scope_globs?.length === 0 && parent.scope_globs.length) {
    throw new HealthInputError("TN-POLICY-LOOSEN", "A child health indicator cannot hide inherited scope");
  }
}

/** The pinned format of the report slot an indicator consumes (CP-0061; the primary report without `health_reports[]`). */
function slotFormat(check: Check | undefined, indicator: string): string | undefined {
  const slot = check ? indicatorSlot(check, indicator) : PRIMARY_SLOT;
  return slot === PRIMARY_SLOT ? check?.report : check?.health_reports?.find(({ id }) => id === slot)?.format;
}

function mode(policy: HealthPolicy, indicator: Indicator, format: string | undefined): RuleMode {
  const capped = format === "lcov" || format === "cobertura" ||
    (indicator.kind === "scalar" ? indicator.population !== "area" :
      indicator.scope === "touched_lines" && !pairedHunksEligible(indicator, format));
  return modes[Math.min(modeRank[ruleMode(policy, "health-ratchet")], modeRank[indicator.mode ?? "observe"],
    capped ? modeRank.advise : modeRank.enforce)] ?? "observe";
}

function matches(file: string, patterns: string[], exclude: string[] = []): boolean {
  return patterns.length > 0 && match({ include: patterns, exclude }, file);
}

function applicability(area: Area, indicator: Indicator, changes: ChangedPath[]): boolean {
  const scope = indicator.scope_globs.length ? indicator.scope_globs : area.paths;
  return changes.some(({ before, after }) => [before, after].some((file) => file &&
    ((matches(file, area.paths) && matches(file, scope, indicator.exclude_globs)) ||
      matches(file, area.dependencies ?? []))));
}

export function resolveHealthOwners(policy: HealthPolicy, area: Area | undefined, indicator: Indicator): string[] {
  const fallback = policy.checks?.[indicator.check]?.owner;
  const owners = unique(indicator.owner ? [indicator.owner] : fallback ? [fallback] : area?.owners ?? []);
  return owners.length && owners.every((id) => policy.owners?.some((owner) => owner.id === id)) ? owners : [];
}

function ownerOf(file: string, areas: HealthFacts["areas"]): string | undefined {
  let selected: string | undefined;
  for (const [name, area] of areas) if (matches(file, area.paths)) selected = name;
  return selected;
}

function countFindings(entry: FindingsEntry, indicator: Extract<Indicator, { kind: "finding_set" }>,
  area: Area, changes: ChangedPath[], areas: HealthFacts["areas"]): Map<string, number> {
  const before = new Set(changes.flatMap((change) =>
    change.before && (!change.after || change.status.startsWith("R")) ? [change.before] : []));
  const after = new Map(changes.flatMap((change) => change.after ? [[change.after, change] as const] : []));
  const seen = new Set<string>();
  const result = new Map<string, number>();
  for (const item of entry.findings) {
    const scope = indicator.scope_globs.length ? indicator.scope_globs : area.paths;
    const fileArea = ownerOf(item.file, areas);
    if (fileArea !== indicator.area || !matches(item.file, scope, indicator.exclude_globs)) continue;
    const change = after.get(item.file);
    const reference = item.referenced_paths?.some((file) => before.has(file));
    const lineHit = change?.hunks.some(({ newStart, newCount }) =>
      newCount > 0 && newStart <= item.end_line && item.line < newStart + newCount);
    if (!reference && (indicator.scope === "touched_files" && !change ||
      indicator.scope === "touched_lines" && !lineHit)) continue;
    const identity = findingIdentity(item, item.file);
    const location = jcs({ ...identity, line: item.line, end_line: item.end_line });
    if (seen.has(location)) continue;
    seen.add(location);
    const previous = change?.status.startsWith("R") ? change.before : undefined;
    const key = hash(previous && ownerOf(previous, areas) === fileArea ? { ...identity, file: previous } : identity);
    result.set(key, (result.get(key) ?? 0) + 1);
  }
  return result;
}

function findingIdentity(item: HealthFinding, file: string) {
  return { rule_id: normalize(item.rule_id), file, symbol: normalize(item.symbol ?? ""), snippet_hash: item.snippet_hash };
}

function inIndicatorScope(file: string, indicator: Extract<Indicator, { kind: "finding_set" }>, area: Area,
  areas: HealthFacts["areas"]): boolean {
  const scope = indicator.scope_globs.length ? indicator.scope_globs : area.paths;
  return ownerOf(file, areas) === indicator.area && matches(file, scope, indicator.exclude_globs);
}

type PairedInput = { hunks: PairedHunk[]; shifted: number; referenced: Map<string, number>; allowances: Record<string, number> };

/** Rebuilds the canonical occurrence map from ALG-15 hunks and both raw reports (#153 CP-0065 §§1, 4–5). */
export function buildPairedHunks(changes: readonly ChangedPath[], baseFindings: readonly HealthFinding[],
  testedFindings: readonly HealthFinding[], indicator: Extract<Indicator, { kind: "finding_set" }>, area: Area,
  areas: HealthFacts["areas"], allowed: Readonly<Record<string, number>>): PairedInput {
  const skeletons: (Omit<PairedHunk, "hunk_id"> & { renamed: boolean; credit: boolean })[] = [];
  for (const change of changes) {
    const renamed = change.status.startsWith("R") && !!change.before && !!change.after;
    // Copies leave their source in place and cross-area renames earn no credit (#153 CP-0065 §5).
    const credit = !change.status.startsWith("C") &&
      (!renamed || ownerOf(change.before ?? "", areas) === ownerOf(change.after ?? "", areas));
    for (const hunk of change.hunks) {
      if (hunk.oldStart === undefined || hunk.oldCount === undefined) {
        throw new HealthInputError("TN-GATE-UNKNOWN", "diff hunk without old range");
      }
      const [old_start, old_end] = hunkRange(hunk.oldStart, hunk.oldCount);
      const [new_start, new_end] = hunkRange(hunk.newStart, hunk.newCount);
      skeletons.push({ old_path: change.before ?? null, new_path: change.after ?? null,
        old_start, old_end, new_start, new_end, old: [], new: [], renamed, credit });
    }
  }
  skeletons.sort(compareHunks);
  const allowances: Record<string, number> = { ...allowed };
  const occurrence = (item: HealthFinding, file: string): PairedOccurrence => ({
    rule_id: item.rule_id, fp_key: hash(findingIdentity(item, file)), line: item.line, end_line: item.end_line,
    symbol: item.symbol ?? null, snippet_hash: item.snippet_hash,
  });
  for (const item of baseFindings) {
    if (!inIndicatorScope(item.file, indicator, area, areas)) continue;
    const hunk = skeletons.find((candidate) => candidate.credit && candidate.old_path === item.file &&
      overlaps(item, candidate.old_start, candidate.old_end));
    // Same-area renames hash old locations with the new path (#153 CP-0065 §5).
    if (hunk) hunk.old.push(occurrence(item, hunk.new_path ?? item.file));
  }
  const removed = new Set(changes.flatMap((change) =>
    change.before && (!change.after || change.status.startsWith("R")) ? [change.before] : []));
  const touched = new Set(changes.flatMap((change) => change.after ? [change.after] : []));
  const referenced = new Map<string, number>();
  const seen = new Set<string>();
  let shifted = 0;
  for (const item of testedFindings) {
    if (!inIndicatorScope(item.file, indicator, area, areas)) continue;
    const location = jcs({ ...findingIdentity(item, item.file), line: item.line, end_line: item.end_line });
    if (seen.has(location)) continue;
    seen.add(location);
    const hunk = skeletons.find((candidate) => candidate.new_path === item.file &&
      overlaps(item, candidate.new_start, candidate.new_end));
    const found = occurrence(item, item.file);
    if (hunk) {
      hunk.new.push(found);
      if (hunk.renamed && hunk.credit && hunk.old_path) {
        const previous = hash(findingIdentity(item, hunk.old_path));
        allowances[found.fp_key] = Math.max(allowed[found.fp_key] ?? 0, allowed[previous] ?? 0);
      }
    } else if (item.referenced_paths?.some((file) => removed.has(file))) {
      referenced.set(found.fp_key, (referenced.get(found.fp_key) ?? 0) + 1);
    } else if (touched.has(item.file)) {
      shifted += 1;
    }
  }
  const hunks = skeletons.map(({ renamed: _renamed, credit: _credit, ...hunk }, hunk_id) => ({
    ...hunk, hunk_id, old: canonicalOccurrences(hunk.old), new: canonicalOccurrences(hunk.new),
  }));
  return { hunks, shifted, referenced, allowances };
}

function pairedCompare(entry: FindingsEntry, baseline: Extract<BaselineEntry, { kind: "finding_set" }>,
  indicator: Extract<Indicator, { kind: "finding_set" }>, area: Area, facts: HealthFacts, slot: ReportSlot & { bytes: Uint8Array },
  expectedDigest: string, result: HealthResult): string | undefined {
  const subject = facts.subject;
  if (!subject) return "TN-GATE-UNKNOWN";
  const map = slot.pairedHunks;
  let baseFindings: HealthFinding[] = [];
  let complete = false;
  if (slot.baseBytes) {
    const report = readHealthReport(slot.format, slot.baseBytes);
    if (!("coverage" in report) || report.scope_digest !== expectedDigest) return "TN-HEALTH-CONFIG-CHANGED";
    complete = report.coverage.complete;
    baseFindings = report.format === "sarif" ? report.findings : report.entries.flatMap((item) =>
      item.kind === "finding_set" && item.indicator === result.indicator && item.area === indicator.area ? item.findings : []);
  }
  if (map && map.scope_digest !== expectedDigest) return "TN-HEALTH-CONFIG-CHANGED";
  const built = buildPairedHunks(facts.changes ?? [], baseFindings, entry.findings, indicator, area, facts.areas,
    baseline.allowed_counts);
  const basis = { check: indicator.check, target_commit: subject.target, base_commit: subject.diffBase,
    tested_commit: subject.tested, max_new: indicator.max_new, allowances: built.allowances };
  const base = map ? {
    commit: map.base_commit, check: map.check,
    report_sha256: map.base_report_sha256, bytes_sha256: slot.baseBytes ? sha256(slot.baseBytes) : null, complete,
  } : null;
  if (map && map.target_commit !== subject.target) {
    return pairedResult(result, pairedRefusal(basis, "wrong-base-report", map.base_commit));
  }
  let outcome = pairHunkFindings(basis, base, {
    commit: map?.tested_commit ?? null, report_sha256: map?.tested_report_sha256 ?? null,
    bytes_sha256: sha256(slot.bytes), shifted: built.shifted,
  }, built.hunks);
  if (!outcome.detail && map && jcs(map.hunks) !== jcs(built.hunks)) {
    outcome = pairedRefusal(basis, "wrong-hunk-scope", map.base_commit, "TN-HEALTH-PROVENANCE",
      "occurrence map differs from the diff and reports");
  }
  if (outcome.detail) return pairedResult(result, outcome);
  // Findings outside every hunk that reference a removed path keep the CP-0039 count rule against what is left.
  const remaining = new Map(Object.entries(built.allowances));
  for (const pair of outcome.paired) {
    const key = built.hunks[pair.hunk_id]?.new[pair.new_index]?.fp_key;
    if (key && (remaining.get(key) ?? 0) > 0) remaining.set(key, (remaining.get(key) ?? 0) - 1);
  }
  const keys = new Set(outcome.excessKeys);
  let excess = outcome.excess;
  for (const [key, count] of built.referenced) {
    const over = Math.max(0, count - (remaining.get(key) ?? 0));
    if (over > 0) keys.add(key);
    excess += over;
  }
  result.excessTotal = excess;
  result.findingKeys = [...keys].sort(ascii);
  result.status = excess > indicator.max_new ? "regressed" : "holding";
  pairedResult(result, outcome);
  return undefined;
}

function pairedResult(result: HealthResult, outcome: PairedOutcome): string | undefined {
  const { admission, matched, credited, excess, paired, rename_matched, reason, detail } = outcome;
  result.paired = {
    admission, matched, credited, excess, paired, rename_matched,
    ...(reason ? { reason } : {}), ...(detail ? { detail } : {}),
  };
  return detail ? outcome.code : undefined;
}

type Rational = [bigint, bigint];

function exact(value: number): Rational {
  const [digits = "", exponent = "0"] = String(value).split("e");
  const [whole = "", fraction = ""] = digits.split(".");
  const power = Number(exponent) - fraction.length;
  const integer = BigInt(whole + fraction);
  return power >= 0 ? [integer * 10n ** BigInt(power), 1n] : [integer, 10n ** BigInt(-power)];
}

export function rational(value: Scalar): Rational | undefined {
  if (value.numerator !== undefined || value.denominator !== undefined) {
    return value.numerator !== undefined && value.denominator !== undefined && value.denominator > 0
      ? [BigInt(value.numerator), BigInt(value.denominator)] : undefined;
  }
  return value.value !== undefined ? exact(value.value) : undefined;
}

function scalarStatus(current: Scalar, baseline: Scalar, indicator: Extract<Indicator, { kind: "scalar" }>,
  expectedPaths: string[]): HealthResult["status"] {
  if (current.denominator === 0) return expectedPaths.length === 0 ? "not-applicable" : "unknown";
  const value = rational(current);
  const floor = rational(baseline);
  if (!value || !floor) return "unknown";
  const delta = (indicator.direction === "up" ? 1n : -1n) * (value[0] * floor[1] - floor[0] * value[1]);
  if (delta > 0n) return "improved";
  if (delta === 0n) return "holding";
  const [tolerance, scale] = exact(indicator.tolerance.value);
  if (indicator.tolerance.kind === "absolute") {
    return -delta * scale > tolerance * value[1] * floor[1] ? "regressed" : "holding";
  }
  const absoluteFloor = floor[0] < 0n ? -floor[0] : floor[0];
  return -delta * scale * 100n > tolerance * absoluteFloor * value[1] ? "regressed" : "holding";
}

function cycleWitness(root: string, members: Set<string>, adjacency: Map<string, string[]>): string {
  const trail = new Map<string, string>();
  const queue = [root];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const current = queue[cursor];
    if (!current) continue;
    for (const next of adjacency.get(current) ?? []) {
      if (next === root) {
        const path = [root, current];
        let ancestor = current;
        while (ancestor !== root) {
          ancestor = trail.get(ancestor) ?? root;
          path.push(ancestor);
        }
        return path.reverse().join(" → ");
      }
      if (!members.has(next) || trail.has(next)) continue;
      trail.set(next, current);
      queue.push(next);
    }
  }
  return "";
}

function compareSequences(left: readonly string[], right: readonly string[]): number {
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const compared = ascii(left[index] ?? "", right[index] ?? "");
    if (compared !== 0) return compared;
  }
  return left.length - right.length;
}

/** The §5 Q5 witness: shortest directed cycle, then ASCII order after canonical rotation. */
function matrixCycleWitness(members: Set<string>, adjacency: Map<string, string[]>): string {
  const ordered = [...members].sort(ascii);
  let winner: string[] | undefined;
  for (const root of ordered) {
    const trail = new Map<string, string>();
    const queue = [root];
    let cycle: string[] | undefined;
    for (let cursor = 0; cursor < queue.length && !cycle; cursor++) {
      const current = queue[cursor];
      if (!current) continue;
      for (const next of adjacency.get(current) ?? []) {
        if (next === root) {
          cycle = [current];
          let ancestor = current;
          while (ancestor !== root) {
            ancestor = trail.get(ancestor) ?? root;
            cycle.push(ancestor);
          }
          cycle.reverse();
          break;
        }
        if (ascii(next, root) < 0 || !members.has(next) || trail.has(next) || next === root) continue;
        trail.set(next, current);
        queue.push(next);
      }
    }
    if (!cycle) continue;
    if (!winner || cycle.length < winner.length || cycle.length === winner.length && compareSequences(cycle, winner) < 0) {
      winner = cycle;
    }
  }
  return winner?.length ? [...winner, winner[0] ?? ""].join(" → ") : "";
}

function cyclicGraphEdgesWithWitness(modules: string[], edges: Edge[],
  witness: (members: Set<string>, adjacency: Map<string, string[]>) => string): CyclicEdge[] {
  const owners = new Map<string, string>();
  const adjacency = new Map(modules.map((module) => [module, [] as string[]]));
  for (const edge of edges) adjacency.get(edge.from_module)?.push(edge.to_module);
  for (const [module, neighbors] of adjacency) adjacency.set(module, unique(neighbors));
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const active = new Set<string>();
  const hints = new Map<string, string>();
  for (const root of modules) {
    if (index.has(root)) continue;
    const frames = [{ node: root, next: 0 }];
    while (frames.length) {
      const frame = frames.at(-1);
      if (!frame) break;
      const { node } = frame;
      if (!index.has(node)) {
        index.set(node, index.size);
        low.set(node, index.size - 1);
        stack.push(node);
        active.add(node);
      }
      const neighbor = adjacency.get(node)?.[frame.next++];
      if (neighbor !== undefined) {
        if (!index.has(neighbor)) frames.push({ node: neighbor, next: 0 });
        else if (active.has(neighbor)) low.set(node, Math.min(low.get(node) ?? 0, index.get(neighbor) ?? 0));
        continue;
      }
      frames.pop();
      const parent = frames.at(-1)?.node;
      if (parent) low.set(parent, Math.min(low.get(parent) ?? 0, low.get(node) ?? 0));
      if (low.get(node) !== index.get(node)) continue;
      const group = new Set<string>();
      let member: string | undefined;
      do {
        member = stack.pop();
        if (member === undefined) break;
        active.delete(member);
        group.add(member);
        owners.set(member, node);
      } while (member !== node);
      if (group.size > 1 || adjacency.get(node)?.includes(node)) {
        hints.set(node, witness(group, adjacency));
      }
    }
  }
  const output: CyclicEdge[] = [];
  const used = new Set<string>();
  const seen = new Set<string>();
  for (const { from_module, to_module } of edges.toSorted((a, b) => ascii(a.from_module, b.from_module) || ascii(a.to_module, b.to_module))) {
    const group = owners.get(from_module);
    if (group === undefined || group !== owners.get(to_module)) continue;
    const key = jcs([from_module, to_module]);
    if (seen.has(key)) continue;
    seen.add(key);
    const hint = used.has(group) ? undefined : hints.get(group);
    if (hint) used.add(group);
    output.push({ kind: "cyclic_edge", rule_id: "r176-cycle", from_module, to_module, ...(hint ? { hint } : {}) });
  }
  return output;
}

export function cyclicGraphEdges(modules: string[], edges: Edge[]): CyclicEdge[] {
  return cyclicGraphEdgesWithWitness(modules, edges, (members, adjacency) =>
    cycleWitness([...members].sort(ascii)[0] ?? "", members, adjacency));
}

export function matrixCyclicGraphEdges(modules: string[], edges: Edge[]): CyclicEdge[] {
  return cyclicGraphEdgesWithWitness(modules, edges, matrixCycleWitness);
}

function architecture(entry: FindingsEntry, facts: HealthFacts, metadata: { analyzed_modules?: string[] },
  matrix: boolean): CyclicEdge[] {
  const graph = entry.architecture_graph;
  const pinned = facts.policy.health?.architecture?.modules;
  if (!graph || !pinned) throw new HealthInputError("TN-GATE-UNKNOWN", "missing architecture graph");
  if (graph.module_map_digest && graph.module_map_digest !== hash(pinned)) {
    throw new HealthInputError("TN-HEALTH-PROVENANCE", "architecture module map changed");
  }
  const observed = new Set(graph.modules);
  const analyzed = new Set(metadata.analyzed_modules);
  const expected = Object.keys(pinned);
  if (expected.some((name) => !observed.has(name) || !analyzed.has(name)) ||
      graph.edges.some((edge) => !observed.has(edge.from_module) || !observed.has(edge.to_module)) ||
      expected.some((name) => !pinned[name]?.area || !facts.areas.has(pinned[name]?.area ?? ""))) {
    throw new HealthInputError("TN-GATE-UNKNOWN", "incomplete architecture graph or area mapping");
  }
  if (observed.size !== expected.length || analyzed.size !== expected.length) {
    throw new HealthInputError("TN-HEALTH-PROVENANCE", "unexpected architecture module");
  }
  return matrix ? matrixCyclicGraphEdges(graph.modules, graph.edges) : cyclicGraphEdges(graph.modules, graph.edges);
}

function compareFindings(entry: FindingsEntry, baseline: Extract<BaselineEntry, { kind: "finding_set" }>,
  indicator: Extract<Indicator, { kind: "finding_set" }>, area: Area, facts: HealthFacts, result: HealthResult,
  matrix: boolean): void {
  const changes = facts.changes ?? [];
  const counts = countFindings(entry, indicator, area, changes, facts.areas);
  if (indicator.rule_scope === "architecture") {
    const edges = architecture(entry, facts, result.coverage ?? {}, matrix);
    result.cyclicEdges = edges;
    const modules = facts.policy.health?.architecture?.modules;
    for (const { hint: _hint, ...edge } of edges) {
      if (modules?.[edge.from_module]?.area !== result.area) continue;
      const key = hash(edge);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const measured = indicator.scope === "area" || !result.coverage?.analyzed_paths?.length ? counts :
    countFindings(entry, { ...indicator, scope: "area" }, area, changes, facts.areas);
  const stale = Object.entries(baseline.allowed_counts).some(([key, allowed]) => allowed > (measured.get(key) ?? 0));
  const excess = [...counts].reduce((sum, [key, count]) => sum + Math.max(0, count - (baseline.allowed_counts[key] ?? 0)), 0);
  result.findingKeys = [...counts].filter(([key, count]) => count > (baseline.allowed_counts[key] ?? 0)).map(([key]) => key).sort(ascii);
  // A fingerprint the floor allows but this run did not find was measured as zero.
  result.observed = { allowed_counts: Object.fromEntries([...Object.keys(baseline.allowed_counts), ...measured.keys()]
    .sort(ascii).map((key) => [key, measured.get(key) ?? 0])) };
  result.excessTotal = excess;
  result.status = excess > indicator.max_new ? "regressed" : stale ? "improved" : "holding";
  if (stale) result.advisory = "baseline stale";
}

function checkSlot(check: Check, slots: ReportSlot[]): ReportSlot & { bytes: Uint8Array } {
  const [slot, ...others] = slots;
  if (!slot?.bytes) throw new HealthInputError("TN-REPORT-MISSING", "health report missing");
  const digest = sha256(slot.bytes);
  if (others.some((other) => !other.bytes || sha256(other.bytes) !== digest || other.exitCode !== slot.exitCode ||
      jcs(other.inputs ?? []) !== jcs(slot.inputs ?? []) || other.configDigest !== slot.configDigest || other.format !== slot.format)) {
    throw new HealthInputError("TN-HEALTH-INCOMPATIBLE", "conflicting reports for one pinned check");
  }
  if (slot.exitCode !== 0) throw new HealthInputError("TN-GATE-UNKNOWN", "health check failed");
  if (slot.format !== check.report || slot.inputs && jcs(slot.inputs) !== jcs(check.inputs ?? []) ||
      slot.configDigest && slot.configDigest !== check.tool?.config_digest) {
    throw new HealthInputError("TN-HEALTH-CONFIG-CHANGED", "report differs from the pinned check");
  }
  return { ...slot, bytes: slot.bytes };
}

function supervisionResult(slots: ReportSlot[], slot: ReportSlot & { bytes: Uint8Array }, report: HealthReport) {
  const binding = slot.supervision;
  if (!binding) return undefined;
  if (!binding.executable_sha256) {
    return { coverage: { complete: false, analyzed_paths: [], analyzed_modules: [] },
      findings: [{ code: "TN-GATE-UNKNOWN", message: "Missing x-executable-sha256 in the pinned check.", fix: "Pin the protected executable digest." }] };
  }
  if (binding.expected_scope.modules.length && !binding.expected_edge_digest) {
    return { coverage: { complete: false, analyzed_paths: [], analyzed_modules: [] },
      findings: [{ code: "TN-GATE-UNKNOWN", message: "Missing x-expected-edge-digest for the pinned module graph.", fix: "Pin the protected edge digest." }] };
  }
  const receipts = slots.map((item) => item.runnerReceipt);
  if (receipts.length > 1 && receipts.some((receipt) => receipt === undefined) ||
      new Set(receipts.filter((receipt) => receipt !== undefined).map((receipt) => jcs(receipt))).size > 1) {
    return { coverage: { complete: false, analyzed_paths: [], analyzed_modules: [] },
      findings: [{ code: "TN-HEALTH-PROVENANCE", message: "Protected runner receipts conflict.", fix: "Use one canonical receipt for the pinned check." }] };
  }
  const receipt = slot.runnerReceipt;
  const graph = "entries" in report ? report.entries.flatMap((entry) => entry.kind === "finding_set" && entry.architecture_graph
    ? [entry.architecture_graph] : []) : [];
  const edges = graph.flatMap((entry) => entry.edges.map(({ from_module, to_module }) => ({ from: from_module, to: to_module })));
  if (graph.length && binding.expected_edge_digest && canonicalEdgeDigest(edges) !== binding.expected_edge_digest) {
    return { coverage: { complete: false, analyzed_paths: [], analyzed_modules: [] },
      findings: [{ code: "TN-HEALTH-PROVENANCE", message: "The report edge digest differs from the pinned protected graph.", fix: "Use the protected report and pinned edge digest." }] };
  }
  return admitRunnerReceipt({ name: slot.check, ...(slot.slot ? { slot: slot.slot } : {}), report_sha256: sha256(slot.bytes) }, binding, receipt);
}

/**
 * CP-0061: admit and reduce the shard reports of a matrix check, or of a check whose bundles claim shards, to the one
 * report the indicator's slot carries. Returns undefined for a plain check so the CP-0039 single-report rule applies.
 */
function matrixReport(name: string, check: Check, indicator: string | undefined, slots: ReportSlot[],
  expectedPaths: string[] | undefined): { format: HealthFormat; report: HealthReport } | undefined {
  if (!check.matrix && slots.every(({ shardId, slot }) => shardId === undefined && slot === undefined)) return undefined;
  const reports: ShardReport[] = [];
  for (const item of slots) {
    if (!item.bytes) throw new HealthInputError("TN-REPORT-MISSING", "health report missing");
    if (item.exitCode !== 0) throw new HealthInputError("TN-GATE-UNKNOWN", "health check failed");
    const pinnedFormat = (item.slot ?? PRIMARY_SLOT) === PRIMARY_SLOT ? check.report
      : check.health_reports?.find(({ id }) => id === item.slot)?.format;
    if (pinnedFormat !== undefined && item.format !== pinnedFormat || item.inputs && jcs(item.inputs) !== jcs(check.inputs ?? []) ||
        item.configDigest && item.configDigest !== check.tool?.config_digest) {
      throw new HealthInputError("TN-HEALTH-CONFIG-CHANGED", "report differs from the pinned check");
    }
    reports.push({ sha256: sha256(item.bytes), report: readHealthReport(item.format, item.bytes),
      ...(item.shardId !== undefined ? { shard_id: item.shardId } : {}), ...(item.slot !== undefined ? { slot: item.slot } : {}),
      ...(item.selector ? { scope_globs: item.selector } : {}) });
  }
  const reduced = reduceHealthReports({ ...check, name }, expectedPaths ? { expectedPaths } : {}, reports);
  if (!reduced) return undefined;
  if (reduced.status === "refused") throw new HealthInputError(reduced.code, reduced.reason);
  const slot = indicator === undefined ? Object.keys(reduced.slots)[0] : indicatorSlot(check, indicator);
  const report = slot === undefined ? undefined : reduced.slots[slot];
  if (!report) throw new HealthInputError("TN-REPORT-MISSING", "health report missing");
  return { format: report.format, report };
}

function evaluateOne(name: string, indicator: Indicator, facts: HealthFacts, scopeConflict?: string): HealthResult {
  const check = facts.policy.checks?.[indicator.check];
  const effectiveMode = mode(facts.policy, indicator, slotFormat(check, name));
  const area = facts.areas.get(indicator.area);
  const applies = area && facts.changes ? applicability(area, indicator, facts.changes) : undefined;
  const laneRequired = facts.laneChecks?.includes(indicator.check) === true;
  const mandatory = laneRequired || (applies === true && effectiveMode === "enforce");
  const result: HealthResult = {
    indicator: name, area: indicator.area, mode: effectiveMode, mandatory,
    blocks: false, gateCredit: 0, status: "unknown",
  };
  if (applies && facts.changes) {
    const scope = indicator.scope_globs.length ? indicator.scope_globs : area?.paths ?? [];
    const added = facts.changes.reduce((total, change) => total + (change.after && matches(change.after, scope, indicator.exclude_globs)
      ? change.hunks.reduce((lines, hunk) => lines + hunk.newCount, 0) : 0), 0);
    result.lowSample = added < (indicator.kind === "scalar" ? indicator.low_sample_under ?? 20 : 20);
  }
  const fail = (code: string, blocks = mandatory): HealthResult => ({ ...result, code, blocks });
  if (applies === false && !laneRequired) return { ...result, status: "not-applicable" };
  if (scopeConflict) {
    result.coverage_unverified = true;
    result.advisory = "coverage_unverified";
    result.supervision_reason = scopeConflict;
    return fail("TN-GATE-UNKNOWN", mandatory && effectiveMode === "enforce");
  }
  try {
    if (!check || !area || applies === undefined) return fail("TN-GATE-UNKNOWN", mandatory || effectiveMode === "enforce");
    const baseline = facts.baseline?.entries[indicator.area + "::" + name];
    const format = slotFormat(check, name);
    const isRaw = format === "lcov" || format === "cobertura";
    if (applies && !baseline && !isRaw) return fail("TN-HEALTH-BASELINE");
    const slots = facts.reports.filter((candidate) => candidate.check === indicator.check);
    const paired = indicator.kind === "finding_set" && pairedHunksEligible(indicator, format);
    // Paired credit needs exactly one authoritative report per side (#153 CP-0065 §6).
    if (paired && (check.matrix || slots.length > 1 ||
        slots.some((slot) => slot.shardId !== undefined || slot.slot !== undefined))) {
      return fail("TN-HEALTH-INCOMPATIBLE");
    }
    const reduced = matrixReport(indicator.check, check, name, slots, facts.expectedPaths?.(indicator.area, indicator));
    let report: HealthReport;
    let slot: (ReportSlot & { bytes: Uint8Array }) | undefined;
    if (reduced) {
      report = reduced.report;
    } else {
      slot = checkSlot(check, slots);
      report = readHealthReport(slot.format, slot.bytes);
    }
    if (slot) {
      if (slot.supervisionRejected) {
        result.coverage_unverified = true;
        result.advisory = "coverage_unverified";
        if (slot.supervisionReason) result.supervision_reason = slot.supervisionReason;
        return fail("TN-HEALTH-PROVENANCE");
      }
      if (slot.supervisionReason) {
        result.coverage_unverified = true;
        result.advisory = "coverage_unverified";
        result.supervision_reason = slot.supervisionReason;
        return fail("TN-GATE-UNKNOWN");
      }
      const supervision = supervisionResult(slots, slot, report);
      if (supervision) {
        if (!supervision.coverage.complete) {
          result.coverage = supervision.coverage;
          result.coverage_unverified = true;
          result.advisory = "coverage_unverified";
          const reason = supervision.findings[0]?.message;
          if (reason) result.supervision_reason = reason;
          return fail(supervision.findings[0]?.code ?? "TN-GATE-UNKNOWN");
        }
        result.runner_receipt_digest = hash(slot.runnerReceipt);
        result.coverage = supervision.coverage;
      }
    }
    if (applies === false) return { ...result, status: "not-applicable" };
    if (!resolveHealthOwners(facts.policy, area, indicator).length) return fail("TN-GATE-UNKNOWN");
    if (!check.tool) return fail("TN-HEALTH-PROVENANCE");
    result.tool = check.tool;
    if (!("coverage" in report)) {
      return { ...result, scope: "area", numerator: report.numerator, denominator: report.denominator,
        missingMetadata: report.missingMetadata };
    }
    const expectedDigest = healthScopeDigest(indicator, area);
    if (!baseline || baseline.kind !== indicator.kind || baseline.area !== indicator.area || baseline.indicator !== name ||
      baseline.scope_digest !== expectedDigest || report.scope_digest !== expectedDigest ||
      baseline.config_digest !== check.tool.config_digest || baseline.tool !== check.tool.name ||
      baseline.tool_version !== check.tool.version) return fail("TN-HEALTH-CONFIG-CHANGED");
    result.coverage ??= report.coverage;
    result.scope_digest = report.scope_digest;
    if (!report.coverage.complete) return fail("TN-GATE-UNKNOWN");
    const expected = facts.expectedPaths?.(indicator.area, indicator) ?? report.coverage.analyzed_paths ?? [];
    if (indicator.kind !== "finding_set" || indicator.rule_scope !== "architecture") {
      const observed = new Set(report.coverage.analyzed_paths ?? []);
      if (expected.some((file) => !observed.has(file))) return fail("TN-GATE-UNKNOWN");
    }
    const entries = report.entries.filter((item) => item.indicator === name && item.area === indicator.area);
    if (entries.length > 1) return fail("TN-HEALTH-INCOMPATIBLE");
    const entry: HealthEntry | undefined = report.format === "sarif" && indicator.kind === "finding_set"
      ? { kind: "finding_set", indicator: name, area: indicator.area, findings: report.findings } : entries[0];
    if (!entry || entry.kind !== indicator.kind) return fail("TN-GATE-UNKNOWN");
    if (entry.kind === "scalar" && indicator.kind === "scalar" && baseline.kind === "scalar") {
      if (entry.population !== indicator.population || entry.unit !== indicator.unit || entry.direction !== indicator.direction) {
        return fail("TN-HEALTH-CONFIG-CHANGED");
      }
      result.status = scalarStatus(entry, baseline, indicator, expected);
      result.observed = { ...(entry.value !== undefined ? { value: entry.value } : {}),
        ...(entry.numerator !== undefined ? { numerator: entry.numerator } : {}),
        ...(entry.denominator !== undefined ? { denominator: entry.denominator } : {}) };
      if (result.status === "unknown") return fail("TN-GATE-UNKNOWN");
    } else if (entry.kind === "finding_set" && indicator.kind === "finding_set" && baseline.kind === "finding_set") {
      if (paired) {
        if (!slot) return fail("TN-HEALTH-INCOMPATIBLE");
        const code = pairedCompare(entry, baseline, indicator, area, facts, slot, expectedDigest, result);
        if (code) return fail(code);
      } else compareFindings(entry, baseline, indicator, area, facts, result, reduced !== undefined);
    }
    if (result.status === "regressed") return fail("TN-HEALTH-REGRESSED", effectiveMode === "enforce");
    if ((result.status === "holding" || result.status === "improved") && effectiveMode === "enforce") result.gateCredit = 1;
    return result;
  } catch (error) {
    if (error instanceof HealthInputError) return fail(error.code);
    throw error;
  }
}

export function evaluateHealth(facts: HealthFacts): HealthResult[] {
  const indicators = Object.entries(facts.policy.health?.indicators ?? {});
  const byCheck = new Map<string, Indicator[]>();
  for (const [, indicator] of indicators) {
    const group = byCheck.get(indicator.check) ?? [];
    group.push(indicator);
    byCheck.set(indicator.check, group);
  }
  const conflicts = new Map<string, string | undefined>();
  for (const [check, group] of byCheck) {
    const slots = facts.reports.filter((slot) => slot.check === check);
    if (protectedHealthCheck(facts.policy.checks?.[check], slots)) conflicts.set(check, healthCheckScope(check, group, facts.areas).conflict);
  }
  const results = indicators.sort(([a], [b]) => ascii(a, b))
    .map(([name, indicator]) => evaluateOne(name, indicator, facts, conflicts.get(indicator.check)));
  const used = new Set(indicators.map(([, indicator]) => indicator.check));
  for (const name of unique(facts.laneChecks ?? [])) {
    const check = facts.policy.checks?.[name];
    if (used.has(name) || !check || !isHealthFormat(check.report)) continue;
    try {
      const slots = facts.reports.filter((candidate) => candidate.check === name);
      if (!matrixReport(name, check, undefined, slots, undefined)) {
        const slot = checkSlot(check, slots);
        readHealthReport(slot.format, slot.bytes);
      }
    } catch (error) {
      if (!(error instanceof HealthInputError)) throw error;
      results.push({ indicator: name, area: "checks", mode: "enforce", mandatory: true, blocks: true,
        gateCredit: 0, status: "unknown", code: error.code });
    }
  }
  return results;
}

export function requiredHealthChecks(policy: HealthPolicy, areas: HealthFacts["areas"], changes: ChangedPath[] | undefined,
  laneChecks: string[]): Set<string> {
  const names = new Set(laneChecks);
  for (const [name, indicator] of Object.entries(policy.health?.indicators ?? {})) {
    const check = policy.checks?.[indicator.check];
    const area = areas.get(indicator.area);
    if (mode(policy, indicator, slotFormat(check, name)) === "enforce" && (!changes || !area || applicability(area, indicator, changes))) {
      names.add(indicator.check);
    }
  }
  return names;
}

export function reportSlots(bundles: readonly {
  bundle: { checks: readonly { name: string; exit_code: number | null; inputs: unknown[]; report: string;
      config_digest?: string; "x-proposed"?: boolean; base_report?: string; paired_hunks?: PairedHunkMap;
      shard_id?: string; slot?: string; scope_globs?: string[]; runner_receipt?: unknown; missing_metadata?: string[] }[];
    run?: { id: string; attempt: number }; tested?: { commit: string; base: string }; "x-repository"?: string };
  files: Map<string, Buffer>;
}[], policy: HealthPolicy): ReportSlot[] {
  return bundles.flatMap(({ bundle, files }) => bundle.checks.flatMap((check) => {
    const pinned = policy.checks?.[check.name];
    // A secondary slot carries its own pinned format (CP-0061); an unpinned slot keeps the primary format for refusal.
    const format = check.slot !== undefined && check.slot !== PRIMARY_SLOT
      ? pinned?.health_reports?.find(({ id }) => id === check.slot)?.format ?? pinned?.report : pinned?.report;
    if (check["x-proposed"] || !format || !isHealthFormat(format)) return [];
    const bytes = files.get(check.report);
    const baseBytes = check.base_report ? files.get(check.base_report) : undefined;
    return [{ check: check.name, format, exitCode: check.exit_code, inputs: check.inputs,
      ...(check.config_digest ? { configDigest: check.config_digest } : {}), ...(bytes ? { bytes } : {}),
      ...(baseBytes ? { baseBytes } : {}), ...(check.paired_hunks ? { pairedHunks: check.paired_hunks } : {}),
      ...(check.shard_id !== undefined ? { shardId: check.shard_id } : {}), ...(check.slot !== undefined ? { slot: check.slot } : {}),
      ...(check.runner_receipt !== undefined ? { runnerReceipt: check.runner_receipt } : {}),
      ...(check.missing_metadata ? { missingMetadata: check.missing_metadata } : {}),
      ...(bundle["x-repository"] ? { repository: bundle["x-repository"] } : {}),
      ...(bundle.run ? { runId: bundle.run.id, attempt: bundle.run.attempt } : {}),
      ...(bundle.tested ? { testedCommit: bundle.tested.commit, baseCommit: bundle.tested.base } : {}),
      ...(check.scope_globs ? { selector: check.scope_globs } : {}) }];
  }));
}
