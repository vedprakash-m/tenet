import { jcs } from "../../core/hash.js";

export const DURABILITY_PROVISIONAL = {
  schemaVersion: 1,
  cohortStartDays: 60,
  outcomeWindowDays: 30,
  openOriginRetentionDays: 45,
  maxLogicalLines: 20_000,
  historyPageSize: 250,
  dayMilliseconds: 86_400_000,
} as const;

export type DurabilityTimeSource = "receipt" | "git";

export type DurabilityCommit = {
  integrated_at: string;
  time_source: DurabilityTimeSource;
  work_id: string | null;
  agent_definition: string | null;
  work_type: string | null;
  attribution_revision: string | null;
};

export type DurabilityOpenLine = {
  line: number;
  origin_commit: string;
  origin_path: string;
  origin_line: number;
  integrated_at: string;
};

export type DurabilityOutcome = {
  origin_commit: string;
  origin_path: string;
  origin_line: number;
  changed_in: string;
  kind: "rewritten" | "reverted";
};

export type DurabilityGap = {
  from_commit: string;
  to_commit: string;
  path: string | null;
  reason: string;
  uncertain_lines: number | null;
};

export type DurabilityState = {
  schema_version: 1;
  processed_head: string | null;
  as_of: string;
  commits: Record<string, DurabilityCommit>;
  open_lines: Record<string, DurabilityOpenLine[]>;
  outcomes: DurabilityOutcome[];
  gaps: DurabilityGap[];
};

export type DurabilityCohort = {
  agent_definition: string | null;
  work_type: string | null;
  eligible_lines: number;
  rewritten_lines: number;
  reverted_lines: number;
  uncertain_lines: number | null;
};

export type DurabilityView = {
  as_of: string;
  processed_head: string | null;
  complete: boolean;
  cohorts: DurabilityCohort[];
  gaps: DurabilityGap[];
};

export type DurabilityReceipt = {
  integration_commit?: string | null;
  commit?: string | null;
  work_id?: string | null;
  integrated_at?: string | null;
  recorded_at?: string | null;
};

export type DurabilityAttribution = {
  integration_commit?: string | null;
  commit?: string | null;
  work_id: string | null;
  agent_definition: string | null;
  work_type: string | null;
  attribution_revision: string;
  supersedes?: string[];
};

export type DurabilityReduction = {
  state: DurabilityState;
  cohorts: DurabilityCohort[];
  gaps: DurabilityGap[];
};

function nullableText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function timestamp(value: unknown, label: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw new TypeError(`${label} must be an RFC 3339 timestamp`);
  }
  return new Date(value).toISOString();
}

function compareNullable(left: string | null, right: string | null): number {
  if (left === right) return 0;
  if (left === null) return -1;
  if (right === null) return 1;
  return left < right ? -1 : 1;
}

function originKey(origin: {
  origin_commit: string;
  origin_path: string;
  origin_line: number;
}): string {
  return `${origin.origin_commit}\0${origin.origin_path}\0${String(origin.origin_line)}`;
}

function gapKey(gap: DurabilityGap): string {
  return `${gap.from_commit}\0${gap.to_commit}\0${gap.path ?? ""}\0${gap.reason}\0${
    gap.uncertain_lines === null ? "null" : String(gap.uncertain_lines)
  }`;
}

export function sortDurabilityGaps(gaps: readonly DurabilityGap[]): DurabilityGap[] {
  const unique = new Map(gaps.map((gap) => [gapKey(gap), { ...gap }]));
  return [...unique.values()].sort(
    (left, right) =>
      compareText(left.from_commit, right.from_commit) ||
      compareText(left.to_commit, right.to_commit) ||
      compareNullable(left.path, right.path) ||
      compareText(left.reason, right.reason),
  );
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function cloneState(state: DurabilityState): DurabilityState {
  return {
    schema_version: 1,
    processed_head: state.processed_head,
    as_of: state.as_of,
    commits: Object.fromEntries(
      Object.entries(state.commits).map(([sha, commit]) => [sha, { ...commit }]),
    ),
    open_lines: Object.fromEntries(
      Object.entries(state.open_lines).map(([path, lines]) => [
        path,
        lines.map((line) => ({ ...line })),
      ]),
    ),
    outcomes: state.outcomes.map((outcome) => ({ ...outcome })),
    gaps: state.gaps.map((gap) => ({ ...gap })),
  };
}

export function emptyDurabilityState(asOf: string): DurabilityState {
  return {
    schema_version: 1,
    processed_head: null,
    as_of: timestamp(asOf, "asOf"),
    commits: {},
    open_lines: {},
    outcomes: [],
    gaps: [],
  };
}

function resolveCommit(
  state: DurabilityState,
  receipt: { integration_commit?: string | null; commit?: string | null; work_id?: string | null },
): { commit: string | null; ambiguous: boolean } {
  const named = nullableText(receipt.integration_commit) ?? nullableText(receipt.commit);
  if (named) {
    const matches = Object.keys(state.commits).filter(
      (sha) => sha === named || sha.startsWith(named),
    );
    if (matches.length === 1) return { commit: matches[0] ?? null, ambiguous: false };
    return { commit: null, ambiguous: true };
  }
  const workId = nullableText(receipt.work_id);
  if (!workId) return { commit: null, ambiguous: true };
  const matches = Object.entries(state.commits)
    .filter(([, commit]) => commit.work_id === workId)
    .map(([sha]) => sha);
  return {
    commit: matches.length === 1 ? (matches[0] ?? null) : null,
    ambiguous: matches.length !== 1,
  };
}

function addGap(
  state: DurabilityState,
  gap: DurabilityGap,
): void {
  state.gaps = sortDurabilityGaps([...state.gaps, gap]);
}

function applyReceipt(
  state: DurabilityState,
  receipt: DurabilityReceipt,
): void {
  const resolved = resolveCommit(state, receipt);
  const at = nullableText(receipt.integrated_at) ?? nullableText(receipt.recorded_at);
  if (!resolved.commit || resolved.ambiguous || !at) {
    const anchor = state.processed_head ?? "";
    addGap(state, {
      from_commit: anchor,
      to_commit: anchor,
      path: null,
      reason: at ? "ambiguous-integration-binding" : "invalid-integration-receipt",
      uncertain_lines: null,
    });
    return;
  }
  const integratedAt = timestamp(at, "integration receipt integrated_at");
  const commit = state.commits[resolved.commit];
  if (!commit) return;
  const receiptWork = nullableText(receipt.work_id);
  if (receiptWork && commit.work_id && commit.work_id !== receiptWork) {
    addGap(state, {
      from_commit: resolved.commit,
      to_commit: resolved.commit,
      path: null,
      reason: "ambiguous-integration-binding",
      uncertain_lines: null,
    });
    return;
  }
  commit.integrated_at = integratedAt;
  commit.time_source = "receipt";
  commit.work_id = receiptWork ?? commit.work_id;
  for (const lines of Object.values(state.open_lines)) {
    for (const line of lines) {
      if (line.origin_commit === resolved.commit) line.integrated_at = integratedAt;
    }
  }
}

function dedupeAttributions(
  records: readonly DurabilityAttribution[],
): DurabilityAttribution[] {
  const unique = new Map<string, DurabilityAttribution>();
  for (const record of records) unique.set(jcs(record), record);
  return [...unique.values()];
}

function applyAttributionGroup(
  state: DurabilityState,
  records: readonly DurabilityAttribution[],
): void {
  const unique = dedupeAttributions(records);
  const superseded = new Set(
    unique.flatMap((record) =>
      (record.supersedes ?? []).filter((value) => typeof value === "string"),
    ),
  );
  const heads = unique.filter(
    (record) => !superseded.has(record.attribution_revision),
  );
  const headValues = [...new Set(heads.map((record) => jcs({
    work_id: record.work_id,
    agent_definition: record.agent_definition,
    work_type: record.work_type,
    attribution_revision: record.attribution_revision,
  })))];
  const bindingRecord = heads[0] ?? unique[0];
  if (!bindingRecord) return;
  const resolved = resolveCommit(state, bindingRecord);
  if (!resolved.commit || resolved.ambiguous) {
    const anchor = state.processed_head ?? "";
    addGap(state, {
      from_commit: anchor,
      to_commit: anchor,
      path: null,
      reason: "ambiguous-attribution-binding",
      uncertain_lines: null,
    });
    return;
  }
  const commit = state.commits[resolved.commit];
  if (!commit) return;
  if (headValues.length !== 1) {
    commit.agent_definition = null;
    commit.work_type = null;
    commit.attribution_revision = null;
    const affected = new Set<string>();
    for (const lines of Object.values(state.open_lines)) {
      for (const line of lines) {
        if (line.origin_commit === resolved.commit) affected.add(originKey(line));
      }
    }
    for (const outcome of state.outcomes) {
      if (outcome.origin_commit === resolved.commit) affected.add(originKey(outcome));
    }
    addGap(state, {
      from_commit: resolved.commit,
      to_commit: resolved.commit,
      path: null,
      reason: "attribution-conflict",
      uncertain_lines: affected.size || null,
    });
    return;
  }
  const head = heads[0];
  if (!head) return;
  commit.work_id = head.work_id;
  commit.agent_definition = head.agent_definition;
  commit.work_type = head.work_type;
  commit.attribution_revision = head.attribution_revision;
}

function originCohort(
  state: DurabilityState,
  commitId: string,
): {
  agent_definition: string | null;
  work_type: string | null;
} {
  const commit = state.commits[commitId];
  return {
    agent_definition: commit?.agent_definition ?? null,
    work_type: commit?.work_type ?? null,
  };
}

function cohortKey(cohort: {
  agent_definition: string | null;
  work_type: string | null;
}): string {
  return `${cohort.agent_definition ?? ""}\0${cohort.work_type ?? ""}`;
}

function cohortAccumulator(
  cohort: {
    agent_definition: string | null;
    work_type: string | null;
  },
): DurabilityCohort {
  return {
    agent_definition: cohort.agent_definition,
    work_type: cohort.work_type,
    eligible_lines: 0,
    rewritten_lines: 0,
    reverted_lines: 0,
    uncertain_lines: 0,
  };
}

function incrementOrigin(
  state: DurabilityState,
  cohortMap: Map<string, DurabilityCohort>,
  originCommit: string,
  field: "eligible_lines" | "rewritten_lines" | "reverted_lines",
): void {
  const category = originCohort(state, originCommit);
  const key = cohortKey(category);
  const cohort = cohortMap.get(key) ?? cohortAccumulator(category);
  cohort[field] += 1;
  cohortMap.set(key, cohort);
}

function addUncertain(
  state: DurabilityState,
  cohortMap: Map<string, DurabilityCohort>,
  originCommit: string,
  count: number,
): void {
  const category = originCohort(state, originCommit);
  const key = cohortKey(category);
  const cohort = cohortMap.get(key) ?? cohortAccumulator(category);
  if (cohort.uncertain_lines !== null) cohort.uncertain_lines += count;
  cohortMap.set(key, cohort);
}

const recomputableEvidenceGapReasons = new Set([
  "ambiguous-integration-binding",
  "invalid-integration-receipt",
  "ambiguous-attribution-binding",
  "attribution-conflict",
]);

function renderNumber(value: number | null): string {
  return value === null ? "unknown" : String(value);
}

export function reduceDurability(
  original: DurabilityState,
  integrations: readonly DurabilityReceipt[],
  attribution: readonly DurabilityAttribution[],
  asOfInput: string,
): DurabilityReduction {
  const state = cloneState(original);
  const asOf = timestamp(asOfInput, "asOf");
  state.as_of = asOf;
  state.gaps = state.gaps.filter(
    (gap) => !recomputableEvidenceGapReasons.has(gap.reason),
  );
  for (const receipt of integrations) applyReceipt(state, receipt);

  const groups = new Map<string, DurabilityAttribution[]>();
  for (const record of attribution) {
    const resolved = resolveCommit(state, record);
    if (!resolved.commit || resolved.ambiguous) {
      applyAttributionGroup(state, [record]);
      continue;
    }
    const canonical = { ...record, integration_commit: resolved.commit };
    const group = groups.get(resolved.commit) ?? [];
    group.push(canonical);
    groups.set(resolved.commit, group);
  }
  for (const records of groups.values()) applyAttributionGroup(state, records);
  state.gaps = sortDurabilityGaps(state.gaps);

  const start = Date.parse(asOf) -
    DURABILITY_PROVISIONAL.cohortStartDays * DURABILITY_PROVISIONAL.dayMilliseconds;
  const end = Date.parse(asOf) -
    DURABILITY_PROVISIONAL.outcomeWindowDays * DURABILITY_PROVISIONAL.dayMilliseconds;
  const origins = new Map<
    string,
    { origin_commit: string; origin_path: string; origin_line: number }
  >();
  for (const lines of Object.values(state.open_lines)) {
    for (const line of lines) origins.set(originKey(line), line);
  }
  for (const outcome of state.outcomes) origins.set(originKey(outcome), outcome);

  const eligibleOrigins = new Set<string>();
  const cohortMap = new Map<string, DurabilityCohort>();
  for (const [key, origin] of origins) {
    const integrated = state.commits[origin.origin_commit]?.integrated_at;
    const time = integrated ? Date.parse(integrated) : Number.NaN;
    if (time < start || time > end || !Number.isFinite(time)) continue;
    eligibleOrigins.add(key);
    incrementOrigin(state, cohortMap, origin.origin_commit, "eligible_lines");
  }

  const uncertainOrigins = new Set<string>();
  const coveredOversize = new Map<DurabilityGap, Set<string>>();
  for (const gap of state.gaps) {
    if (gap.reason !== "oversize-path") continue;
    const covered = new Set<string>();
    const currentOriginPaths = new Set(
      (gap.path ? state.open_lines[gap.path] ?? [] : []).map(
        (line) => line.origin_path,
      ),
    );
    const changedAtStep = state.outcomes.filter(
      (outcome) => outcome.changed_in === gap.to_commit,
    );
    for (const outcome of state.outcomes) {
      if (outcome.changed_in !== gap.to_commit) continue;
      if (
        gap.path !== null &&
        outcome.origin_path !== gap.path &&
        !currentOriginPaths.has(outcome.origin_path)
      ) continue;
      const key = originKey(outcome);
      covered.add(key);
      const originAt = Date.parse(
        state.commits[outcome.origin_commit]?.integrated_at ?? "",
      );
      const changedAt = Date.parse(
        state.commits[outcome.changed_in]?.integrated_at ?? "",
      );
      if (
        !Number.isFinite(originAt) ||
        !Number.isFinite(changedAt) ||
        changedAt < originAt ||
        changedAt >
          originAt +
            DURABILITY_PROVISIONAL.outcomeWindowDays *
              DURABILITY_PROVISIONAL.dayMilliseconds
      ) continue;
      uncertainOrigins.add(key);
    }
    if (
      covered.size === 0 &&
      changedAtStep.length === 1 &&
      gap.path !== null &&
      currentOriginPaths.size === 0
    ) {
      const only = changedAtStep[0];
      if (only) {
        const key = originKey(only);
        covered.add(key);
        const originAt = Date.parse(
          state.commits[only.origin_commit]?.integrated_at ?? "",
        );
        const changedAt = Date.parse(
          state.commits[only.changed_in]?.integrated_at ?? "",
        );
        if (
          Number.isFinite(originAt) &&
          Number.isFinite(changedAt) &&
          changedAt >= originAt &&
          changedAt <=
            originAt +
              DURABILITY_PROVISIONAL.outcomeWindowDays *
                DURABILITY_PROVISIONAL.dayMilliseconds
        ) {
          uncertainOrigins.add(key);
        }
      }
    }
    for (const [key, origin] of origins) {
      if (
        origin.origin_commit !== gap.to_commit ||
        (gap.path !== null && origin.origin_path !== gap.path)
      ) continue;
      covered.add(key);
      uncertainOrigins.add(key);
    }
    coveredOversize.set(gap, covered);
  }
  for (const key of eligibleOrigins) {
    if (!uncertainOrigins.has(key)) continue;
    const origin = origins.get(key);
    if (origin) addUncertain(state, cohortMap, origin.origin_commit, 1);
  }

  for (const outcome of state.outcomes) {
    if (!eligibleOrigins.has(originKey(outcome))) continue;
    const originAt = Date.parse(state.commits[outcome.origin_commit]?.integrated_at ?? "");
    const changedAt = Date.parse(state.commits[outcome.changed_in]?.integrated_at ?? "");
    if (
      changedAt < originAt ||
      changedAt >
        originAt +
          DURABILITY_PROVISIONAL.outcomeWindowDays *
            DURABILITY_PROVISIONAL.dayMilliseconds ||
      !Number.isFinite(changedAt) ||
      !Number.isFinite(originAt)
    ) continue;
    if (uncertainOrigins.has(originKey(outcome))) continue;
    incrementOrigin(
      state,
      cohortMap,
      outcome.origin_commit,
      outcome.kind === "reverted" ? "reverted_lines" : "rewritten_lines",
    );
  }

  for (const gap of state.gaps) {
    let remaining = gap.uncertain_lines;
    if (gap.reason === "oversize-path" && remaining !== null) {
      remaining = Math.max(
        0,
        remaining - (coveredOversize.get(gap)?.size ?? 0),
      );
      if (remaining === 0) continue;
    }
    if (remaining === null) {
      const category = { agent_definition: null, work_type: null };
      const key = cohortKey(category);
      const cohort = cohortMap.get(key) ?? cohortAccumulator(category);
      cohort.uncertain_lines = null;
      cohortMap.set(key, cohort);
      continue;
    }
    const commit = state.commits[gap.to_commit];
    const integrated = commit?.integrated_at;
    if (integrated && (Date.parse(integrated) < start || Date.parse(integrated) > end)) {
      continue;
    }
    const category = originCohort(state, gap.to_commit);
    const key = cohortKey(category);
    const cohort = cohortMap.get(key) ?? cohortAccumulator(category);
    if (cohort.uncertain_lines !== null) {
      cohort.uncertain_lines += remaining;
    }
    cohortMap.set(key, cohort);
  }

  const cohorts = [...cohortMap.values()].sort(
    (left, right) =>
      compareNullable(left.agent_definition, right.agent_definition) ||
      compareNullable(left.work_type, right.work_type),
  );
  state.gaps = sortDurabilityGaps(state.gaps);
  return { state, cohorts, gaps: state.gaps };
}

export function durabilityView(reduction: DurabilityReduction): DurabilityView {
  return {
    as_of: reduction.state.as_of,
    processed_head: reduction.state.processed_head,
    complete: reduction.gaps.length === 0,
    cohorts: reduction.cohorts,
    gaps: reduction.gaps,
  };
}

export function renderDurability(view: DurabilityView): string {
  const lines = [
    "# 30-day durability (provisional)",
    "",
    `As of: ${view.as_of}`,
    `Processed head: ${view.processed_head ?? "unavailable"}`,
    `Complete: ${view.complete ? "yes" : "no"}`,
    "",
    "| Agent definition | Work type | Eligible | Rewritten | Reverted | Uncertain |",
    "|---|---|---:|---:|---:|---:|",
  ];
  for (const cohort of view.cohorts) {
    lines.push(
      `| ${cohort.agent_definition ?? "unknown"} | ${cohort.work_type ?? "unknown"} | ${String(
        cohort.eligible_lines,
      )} | ${String(cohort.rewritten_lines)} | ${String(
        cohort.reverted_lines,
      )} | ${renderNumber(cohort.uncertain_lines)} |`,
    );
  }
  if (view.cohorts.length === 0) lines.push("| unknown | unknown | 0 | 0 | 0 | 0 |");
  lines.push("", "## Gaps", "");
  if (view.gaps.length === 0) {
    lines.push("None.");
  } else {
    for (const gap of view.gaps) {
      lines.push(
        `- ${gap.reason}: ${gap.from_commit}..${gap.to_commit}${
          gap.path ? ` ${gap.path}` : ""
        } (uncertain_lines: ${renderNumber(gap.uncertain_lines)})`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
