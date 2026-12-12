// CP-0061 matrix and multi-run reduction. Admits the reports of one pinned check across the shards its target
// manifest declares, refuses anything the manifest does not account for, and reduces each report slot to one
// normalized report that the CP-0039 evaluator then compares. Answers to the open questions follow the unapproved
// decision brief in PR #153 (`health-followon-decisions.md`, CP-0061 §§1–5); each is isolated and named below.
import { jcs } from "../core/hash.js";
import { match } from "../policy/index.js";
import type { HealthEntry, HealthFinding, HealthReport } from "../reports/health.js";
import type { TenetYaml } from "../types/generated.js";

type Check = NonNullable<TenetYaml["checks"]>[string];
export type MatrixManifest = NonNullable<Check["matrix"]>;
export type MatrixShard = MatrixManifest["shards"][number];
type ScalarEntry = Extract<HealthEntry, { kind: "scalar" }>;
type FindingEntry = Extract<HealthEntry, { kind: "finding_set" }>;
type NativeReport = Extract<HealthReport, { coverage: unknown }>;

/** The check as pinned in the target `tenet.yaml`. */
export type PinnedCheck = Pick<Check, "report" | "matrix" | "health_reports"> & { name: string };
/** Facts about the checked subject that admission may need. */
export type CheckedSubject = { expectedPaths?: readonly string[] };
/** One admitted, already parsed report with the identity its bundle entry claims. */
export type ShardReport = {
  shard_id?: string;
  slot?: string;
  /** Digest of the raw report bytes. */
  sha256: string;
  /** Selector the producing job claims to have run, when its bundle entry names one. */
  scope_globs?: string[];
  report: HealthReport;
};

export type MatrixReason =
  | "matrix-manifest-absent" | "invalid-manifest" | "unknown-slot" | "unknown-shard" | "missing-shard"
  | "swapped-scope" | "overlapping-selector" | "conflicting-payload" | "non-additive-scalar";

export type MatrixRefusal = {
  status: "refused";
  code: "TN-POLICY-SCHEMA" | "TN-HEALTH-INCOMPATIBLE" | "TN-REPORT-MISSING" | "TN-HEALTH-PROVENANCE";
  reason: string;
  detail: { check: string; reason: MatrixReason; shard_ids: string[]; slot: string | null };
};
export type MatrixResult = { status: "pass"; slots: Record<string, HealthReport>; shards: string[] } | MatrixRefusal;

export const PRIMARY_SLOT = "report";

// Route each reason to its registered code (#153 CP-0061 §2), with a plain-words explanation.
const routes: Record<MatrixReason, [MatrixRefusal["code"], string]> = {
  "matrix-manifest-absent": ["TN-POLICY-SCHEMA", "matrix manifest absent"],
  "invalid-manifest": ["TN-POLICY-SCHEMA", "matrix manifest is invalid"],
  "unknown-slot": ["TN-HEALTH-INCOMPATIBLE", "report slot is not pinned"],
  "unknown-shard": ["TN-HEALTH-INCOMPATIBLE", "unknown shard"],
  "missing-shard": ["TN-REPORT-MISSING", "required shard missing"],
  "swapped-scope": ["TN-HEALTH-PROVENANCE", "scope mismatch"],
  "overlapping-selector": ["TN-HEALTH-INCOMPATIBLE", "overlapping selectors"],
  "conflicting-payload": ["TN-HEALTH-INCOMPATIBLE", "conflicting shard payload"],
  "non-additive-scalar": ["TN-HEALTH-INCOMPATIBLE", "non-additive scalar cannot be summed across shards"],
};

const ascii = (a: string, b: string): number => Buffer.compare(Buffer.from(a), Buffer.from(b));
const unique = (items: readonly string[]): string[] => [...new Set(items)].sort(ascii);

function refuse(check: string, reason: MatrixReason, shards: readonly string[], slot: string | null): MatrixRefusal {
  const [code, text] = routes[reason];
  return { status: "refused", code, reason: text, detail: { check, reason, shard_ids: unique(shards), slot } };
}

/** Pinned slot IDs: the primary report plus `health_reports[]` (#153 CP-0061 §1). */
export function pinnedSlots(check: Pick<Check, "health_reports">): string[] {
  return unique([PRIMARY_SLOT, ...(check.health_reports ?? []).map(({ id }) => id)]);
}

/** The slot an indicator consumes (#153 CP-0061 §1): the `health_reports[]` entry naming it, else the primary report. */
export function indicatorSlot(check: Pick<Check, "health_reports">, indicator: string): string {
  return check.health_reports?.find(({ indicators }) => indicators.includes(indicator))?.id ?? PRIMARY_SLOT;
}

function validManifest(matrix: MatrixManifest): boolean {
  const ids = matrix.shards.map(({ id }) => id);
  // Distinct shards need their own selector; agree shards default to the indicator's scope (#153 CP-0061 §1).
  return matrix.shards.length > 0 && new Set(ids).size === ids.length &&
    (matrix.mode === "matrix-agree" || matrix.shards.every(({ scope_globs }) => scope_globs?.length));
}

/** Deduplicate exact ALG-16 locations and sort canonically. */
function canonicalFindings(findings: readonly HealthFinding[]): HealthFinding[] {
  const seen = new Map<string, HealthFinding>();
  for (const item of findings) {
    const key = jcs({ rule_id: item.rule_id, file: item.file, line: item.line, end_line: item.end_line,
      symbol: item.symbol ?? "", snippet_hash: item.snippet_hash });
    if (!seen.has(key)) seen.set(key, item);
  }
  return [...seen].sort(([a], [b]) => ascii(a, b)).map(([, item]) => item);
}

/** A report with exact ALG-16 locations deduplicated across SARIF runs and shards, in canonical order (#153 CP-0061 §4). */
function canonicalReport(report: HealthReport): HealthReport {
  if (!("coverage" in report)) return report;
  const coverage = {
    complete: report.coverage.complete,
    ...(report.coverage.analyzed_paths ? { analyzed_paths: unique(report.coverage.analyzed_paths) } : {}),
    ...(report.coverage.analyzed_modules ? { analyzed_modules: unique(report.coverage.analyzed_modules) } : {}),
  };
  return { ...report, coverage, findings: canonicalFindings(report.findings),
    entries: report.entries.map((entry) => entry.kind === "finding_set"
      ? { ...entry, findings: canonicalFindings(entry.findings) } : entry) };
}

/** Agree-mode sampled runs compare metadata, then concatenate each shard's positional sample observations. */
function normalizeAgreement(report: HealthReport): string {
  const { rawItems: _rawItems, ...rest } = canonicalReport(report);
  if (!("coverage" in rest)) return jcs(rest);
  return jcs({
    ...rest,
    entries: rest.entries.map((entry) => {
      if (entry.kind !== "scalar" || entry.population !== "sampled_runs" || entry.samples === undefined) return entry;
      const { samples: _samples, value: _value, numerator: _numerator, denominator: _denominator, ...metadata } = entry;
      return metadata;
    }),
  });
}

function concatenateSamples(reports: readonly ShardReport[]): HealthReport | "conflicting-payload" {
  const [first] = reports;
  if (!first || unique(reports.map(({ report }) => normalizeAgreement(report))).length !== 1) {
    return "conflicting-payload";
  }
  const output = canonicalReport(first.report);
  if (!("coverage" in output)) return output;
  let firstSamples = 0;
  let totalSamples = 0;
  const entries: HealthEntry[] = [];
  for (const [index, entry] of output.entries.entries()) {
    if (entry.kind !== "scalar" || entry.population !== "sampled_runs" || entry.samples === undefined) {
      entries.push(entry);
      continue;
    }
    const samples: Record<string, unknown>[] = [];
    for (const { report } of reports) {
      if (!("coverage" in report)) return "conflicting-payload";
      const next = report.entries[index];
      if (!next || next.kind !== "scalar" || next.population !== "sampled_runs" || next.samples === undefined) {
        return "conflicting-payload";
      }
      samples.push(...next.samples);
    }
    firstSamples += entry.samples.length;
    totalSamples += samples.length;
    const { value: _value, numerator: _numerator, denominator: _denominator, ...metadata } = entry;
    entries.push({ ...metadata, samples });
  }
  return { ...output, entries, rawItems: output.rawItems - firstSamples + totalSamples };
}

const covered = (report: HealthReport): string[] => "coverage" in report
  ? [...report.coverage.analyzed_paths ?? [], ...report.coverage.analyzed_modules ?? []] : [];

/** Sum additive integer components of one scalar entry across shards (#153 CP-0061 §3). */
function sumScalars(entries: readonly ScalarEntry[]): ScalarEntry | undefined {
  const [first] = entries;
  if (!first) return undefined;
  let numerator = 0;
  let denominator = 0;
  for (const entry of entries) {
    if (!Number.isSafeInteger(entry.numerator) || !Number.isSafeInteger(entry.denominator) || entry.value !== undefined ||
        entry.unit !== first.unit || entry.direction !== first.direction || entry.population !== first.population) {
      return undefined;
    }
    numerator += entry.numerator ?? 0;
    denominator += entry.denominator ?? 0;
  }
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator)) return undefined;
  const { value: _value, ...rest } = first;
  return { ...rest, numerator, denominator };
}

/** Union of architecture graphs, composed before the SCC evaluator runs (#153 CP-0061 §5). */
function composeGraphs(sets: readonly FindingEntry[]): FindingEntry["architecture_graph"] | "conflicting-payload" | undefined {
  const graphs = sets.flatMap(({ architecture_graph }) => architecture_graph ? [architecture_graph] : []);
  if (!graphs.length) return undefined;
  const digests = unique(graphs.flatMap(({ module_map_digest }) => module_map_digest ? [module_map_digest] : []));
  if (digests.length > 1 || graphs.length !== sets.length) return "conflicting-payload";
  const edges = new Map(graphs.flatMap(({ edges }) => edges).map((edge) => [jcs(edge), edge]));
  return {
    modules: unique(graphs.flatMap(({ modules }) => modules)),
    edges: [...edges].sort(([a], [b]) => ascii(a, b)).map(([, edge]) => edge),
    ...(digests[0] ? { module_map_digest: digests[0] } : {}),
  };
}

function composeEntries(native: readonly NativeReport[]): HealthEntry[] | "non-additive-scalar" | "conflicting-payload" {
  const groups = new Map<string, HealthEntry[]>();
  for (const report of native) {
    for (const entry of report.entries) {
      const key = jcs([entry.kind, entry.area, entry.indicator]);
      groups.set(key, [...groups.get(key) ?? [], entry]);
    }
  }
  const composed: HealthEntry[] = [];
  for (const [, group] of [...groups].sort(([a], [b]) => ascii(a, b))) {
    const [head] = group;
    if (!head) continue;
    if (head.kind === "scalar") {
      const sum = sumScalars(group as ScalarEntry[]);
      if (!sum) return "non-additive-scalar";
      composed.push(sum);
      continue;
    }
    const sets = group as FindingEntry[];
    const graph = composeGraphs(sets);
    if (graph === "conflicting-payload") return graph;
    composed.push({ kind: "finding_set", area: head.area, indicator: head.indicator,
      findings: canonicalFindings(sets.flatMap(({ findings }) => findings)), ...(graph ? { architecture_graph: graph } : {}) });
  }
  return composed;
}

/** Compose distinct shards of one slot into one normalized report, or name the reason it cannot be composed. */
function compose(reports: readonly HealthReport[]): HealthReport | "non-additive-scalar" | "conflicting-payload" {
  const [first] = reports;
  if (!first || reports.some((report) => report.format !== first.format)) return "conflicting-payload";
  if (!("coverage" in first)) {
    const raw = reports.filter((report): report is Exclude<HealthReport, NativeReport> => !("coverage" in report));
    return { ...first, numerator: raw.reduce((total, report) => total + report.numerator, 0),
      denominator: raw.reduce((total, report) => total + report.denominator, 0),
      rawItems: raw.reduce((total, report) => total + report.rawItems, 0) };
  }
  const native = reports as NativeReport[];
  if (native.some((report) => report.scope_digest !== first.scope_digest)) return "conflicting-payload";
  const entries = composeEntries(native);
  if (typeof entries === "string") return entries;
  const paths = native.flatMap(({ coverage }) => coverage.analyzed_paths ?? []);
  const modules = native.flatMap(({ coverage }) => coverage.analyzed_modules ?? []);
  return {
    format: first.format, scope_digest: first.scope_digest,
    coverage: { complete: native.every(({ coverage }) => coverage.complete),
      ...(native.some(({ coverage }) => coverage.analyzed_paths) ? { analyzed_paths: unique(paths) } : {}),
      ...(native.some(({ coverage }) => coverage.analyzed_modules) ? { analyzed_modules: unique(modules) } : {}) },
    entries, findings: canonicalFindings(native.flatMap(({ findings }) => findings)),
    rawItems: native.reduce((total, { rawItems }) => total + rawItems, 0),
  };
}

/** Distinct selectors must resolve to disjoint pinned paths or modules (#153 CP-0061 §4). */
function distinctOverlap(shards: readonly MatrixShard[], reports: readonly ShardReport[],
  expected: readonly string[] | undefined): string[] {
  const overlapping = new Set<string>();
  const globs = new Map<string, string>();
  for (const shard of shards) {
    for (const glob of shard.scope_globs ?? []) {
      const other = globs.get(glob);
      if (other !== undefined && other !== shard.id) overlapping.add(other).add(shard.id);
      globs.set(glob, shard.id);
    }
  }
  const files = unique([...expected ?? [], ...reports.flatMap(({ report }) => covered(report))]);
  for (const file of files) {
    const owners = shards.filter((shard) => match(shard.scope_globs ?? [], file)).map(({ id }) => id);
    if (owners.length > 1) for (const id of owners) overlapping.add(id);
  }
  return unique([...overlapping]);
}

/** Admit one slot's shard reports: refuse unknown, conflicting, swapped or missing shards. */
function admitSlot(name: string, slot: string, matrix: MatrixManifest, inSlot: readonly ShardReport[],
  expected: readonly string[] | undefined): Map<string, ShardReport> | MatrixRefusal {
  const pinned = new Map(matrix.shards.map((shard) => [shard.id, shard]));
  const unknown = inSlot.filter(({ shard_id }) => shard_id === undefined || !pinned.has(shard_id));
  if (unknown.length) return refuse(name, "unknown-shard", unknown.map(({ shard_id }) => shard_id ?? ""), slot);
  const byShard = new Map<string, ShardReport>();
  for (const item of inSlot.toSorted((a, b) => ascii(a.shard_id ?? "", b.shard_id ?? "") || ascii(a.sha256, b.sha256))) {
    const id = item.shard_id ?? "";
    const previous = byShard.get(id);
    // A rerun of one shard must reproduce its bytes exactly.
    if (previous && previous.sha256 !== item.sha256) return refuse(name, "conflicting-payload", [id], slot);
    byShard.set(id, item);
  }
  const swapped = [...byShard].filter(([id, item]) => {
    const selector = pinned.get(id)?.scope_globs;
    if (!selector) return false;
    return !!item.scope_globs && jcs(item.scope_globs) !== jcs(selector) ||
      covered(item.report).some((file) => !match(selector, file));
  }).map(([id]) => id);
  if (swapped.length) return refuse(name, "swapped-scope", swapped, slot);
  const missing = matrix.shards.filter((shard) => !byShard.has(shard.id) && (shard.required !== false ||
    // An optional shard may be absent only while the expected population stays covered (#153 CP-0061 §1).
    matrix.mode === "matrix-distinct" && (!expected || expected.some((file) => match(shard.scope_globs ?? [], file))) ||
    matrix.mode === "matrix-agree" && byShard.size === 0));
  if (missing.length) return refuse(name, "missing-shard", missing.map(({ id }) => id), slot);
  return byShard;
}

/**
 * Admits and reduces the reports of one pinned check. Without a target matrix, returns undefined so the caller keeps
 * the CP-0039 single-report rule; a shard identity without a manifest is refused. The result does not depend on the
 * order reports arrive in.
 */
export function reduceHealthReports(pinnedCheck: PinnedCheck, checkedSubject: CheckedSubject,
  reports: readonly ShardReport[]): MatrixResult | undefined {
  const name = pinnedCheck.name;
  const matrix = pinnedCheck.matrix;
  if (!matrix) {
    const sharded = reports.flatMap(({ shard_id }) => shard_id === undefined ? [] : [shard_id]);
    return sharded.length ? refuse(name, "matrix-manifest-absent", sharded, null) : undefined;
  }
  if (!validManifest(matrix)) return refuse(name, "invalid-manifest", [], null);
  const slots = pinnedSlots(pinnedCheck);
  const strays = reports.filter(({ slot }) => !slots.includes(slot ?? PRIMARY_SLOT));
  if (strays.length) {
    return refuse(name, "unknown-slot", strays.flatMap(({ shard_id }) => shard_id ? [shard_id] : []),
      unique(strays.map(({ slot }) => slot ?? PRIMARY_SLOT))[0] ?? null);
  }
  const output: Record<string, HealthReport> = {};
  const present = new Set<string>();
  for (const slot of slots) {
    const inSlot = reports.filter((item) => (item.slot ?? PRIMARY_SLOT) === slot);
    // A slot no shard reported is left out; the indicator that consumes it then reports the missing report itself.
    if (!inSlot.length) continue;
    const admitted = admitSlot(name, slot, matrix, inSlot, checkedSubject.expectedPaths);
    if (!(admitted instanceof Map)) return admitted;
    const ordered = [...admitted].sort(([a], [b]) => ascii(a, b));
    const ids = ordered.map(([id]) => id);
    for (const id of ids) present.add(id);
    if (matrix.mode === "matrix-agree") {
      const reduced = concatenateSamples(ordered.map(([, item]) => item));
      if (typeof reduced === "string") return refuse(name, reduced, ids, slot);
      output[slot] = reduced;
      continue;
    }
    const overlap = distinctOverlap(matrix.shards, ordered.map(([, item]) => item), checkedSubject.expectedPaths);
    if (overlap.length) return refuse(name, "overlapping-selector", overlap, slot);
    const reduced = compose(ordered.map(([, item]) => item.report));
    if (typeof reduced === "string") return refuse(name, reduced, ids, slot);
    output[slot] = reduced;
  }
  return { status: "pass", slots: output, shards: unique([...present]) };
}
