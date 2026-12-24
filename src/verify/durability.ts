import { jcs } from "../core/hash.js";

export type DurabilityLine = {
  line: number;
  origin_commit: string;
  origin_path?: string | null;
  origin_line?: number | null;
  integrated_at: string | null;
  attribution_revision?: string | null;
};

export type DurabilityCommit = {
  integrated_at: string | null;
  time_source: "receipt" | "git" | null;
  work_id: string | null;
  agent_definition: string | null;
  work_type: string | null;
  attribution_revision: string | null;
  added_lines: number | null;
};

export type DurabilityOutcome = {
  origin_commit: string;
  origin_path: string | null;
  origin_line: number | null;
  changed_in: string;
  kind: "rewritten" | "reverted";
};

export type DurabilityGap = {
  from_commit: string | null;
  to_commit: string | null;
  path: string | null;
  reason: "lineage-unavailable" | "oversize-path" | "attribution-conflict";
  uncertain_lines: number | null;
};

export type DurabilityCohortInput = {
  work_id?: string | null;
  agent_definition?: string | null;
  work_type?: string | null;
  origin_commit: string;
  integrated_at?: string | null;
  late_receipt_at?: string | null;
  attribution_revision?: string | null;
  late_attribution?: { agent_definition: string | null; attribution_revision: string; effective_at: string; supersedes?: string } | null;
  commit_count?: number;
  path?: string;
  changed_lines?: number;
  open_lines?: DurabilityLine[];
};

export type DurabilityHistory = {
  commit: string;
  parent: string | null;
  integrated_at: string;
  work_id?: string | null;
  agent_definition?: string | null;
  work_type?: string | null;
  attribution_revision?: string | null;
  message?: string;
  inverse?: { commit: string; paths: string[] };
  paths?: Record<string, { old?: string | null; current?: string | null; hunks?: Array<{ oldStart: number; oldCount: number; newStart: number; newCount: number }>; renamed_from?: string; binary?: boolean; oversized?: boolean }>;
};

export type DurabilityState = {
  schema_version: 1;
  processed_head: string | null;
  as_of: string | null;
  commits: Record<string, DurabilityCommit>;
  open_lines: Record<string, DurabilityLine[]>;
  outcomes: DurabilityOutcome[];
  gaps: DurabilityGap[];
};

export type DurabilityCohort = {
  agent_definition: string | null;
  work_type: string | null;
  eligible_lines: number | null;
  rewritten_lines: number | null;
  reverted_lines: number | null;
  uncertain_lines: number | null;
};

export type DurabilityView = {
  as_of: string;
  processed_head: string | null;
  status: "holding" | "incomplete" | "uncertain";
  complete: boolean;
  cohorts: DurabilityCohort[];
  gaps: DurabilityGap[];
  message?: string;
  unknown_author_commits: number;
};

export type DurabilityIntegration = {
  commit: string;
  work_id?: string | null;
  integrated_at: string | null;
  revision?: string;
  accepted?: boolean;
  supersedes?: string | null;
};

export type DurabilityAttribution = {
  commit: string;
  work_id?: string | null;
  agent_definition: string | null;
  work_type?: string | null;
  revision: string;
  supersedes?: string | null;
  accepted?: boolean;
};

const day = 86_400_000;
const originHistory = new WeakMap<DurabilityState, Map<string, DurabilityHistory>>();

export function emptyDurabilityState(): DurabilityState {
  return { schema_version: 1, processed_head: null, as_of: null, commits: {}, open_lines: {}, outcomes: [], gaps: [] };
}

function ascii(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function ordered<T>(values: T[], key: (value: T) => string): T[] {
  return [...values].sort((left, right) => ascii(key(left), key(right)));
}

function nullableText(left: string | null, right: string | null): number {
  if (left === right) return 0;
  if (left === null) return -1;
  if (right === null) return 1;
  return ascii(left, right);
}

export function canonicalDurability(value: { cohorts: DurabilityCohort[]; gaps: DurabilityGap[] }): string {
  return jcs({ cohorts: value.cohorts, gaps: value.gaps });
}

export function trimDurabilityLineage(state: DurabilityState, asOf: string): DurabilityState {
  const cutoff = Date.parse(asOf) - 45 * day;
  const next = structuredClone(state);
  for (const [path, lines] of Object.entries(next.open_lines)) {
    const retained = lines.filter((line) => {
      const time = next.commits[line.origin_commit]?.integrated_at ?? line.integrated_at;
      return time !== null && Date.parse(time) >= cutoff;
    });
    if (retained.length) next.open_lines[path] = retained;
    else delete next.open_lines[path];
  }
  return next;
}

function lineKey(line: { origin_commit: string; origin_path?: string | null; origin_line?: number | null }): string {
  return JSON.stringify([line.origin_commit, line.origin_path ?? null, line.origin_line ?? null]);
}

function originPath(line: DurabilityLine, fallback: string): string {
  return line.origin_path ?? fallback;
}

function outcomeSeen(state: DurabilityState, item: DurabilityOutcome): boolean {
  return state.outcomes.some((outcome) => lineKey(outcome) === lineKey(item));
}

type PathChange = NonNullable<DurabilityHistory["paths"]>[string];

function logicalParts(text: string | null | undefined): string[] {
  if (text === null || text === undefined || text.length === 0) return [];
  const parts = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  if (parts.at(-1) === "") parts.pop();
  return parts;
}

function hunks(change: PathChange): NonNullable<PathChange["hunks"]> {
  if (change.hunks?.length) return change.hunks;
  const old = logicalParts(change.old), current = logicalParts(change.current);
  if (!old.length && current.length) return [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: current.length }];
  if (old.length && !current.length) return [{ oldStart: 1, oldCount: old.length, newStart: 0, newCount: 0 }];
  return [];
}

export function inverseDurabilityPatch(origin: PathChange, current: PathChange): boolean {
  const before = hunks(origin), after = hunks(current);
  if (!before.length || before.length !== after.length) return false;
  const originOld = logicalParts(origin.old), originNew = logicalParts(origin.current);
  const currentOld = logicalParts(current.old), currentNew = logicalParts(current.current);
  return before.every((hunk, index) => {
    const inverse = after[index]!;
    const oldStart = hunk.oldCount ? hunk.oldStart - 1 : hunk.oldStart;
    const newStart = hunk.newCount ? hunk.newStart - 1 : hunk.newStart;
    const inverseOld = inverse.oldCount ? inverse.oldStart - 1 : inverse.oldStart;
    const inverseNew = inverse.newCount ? inverse.newStart - 1 : inverse.newStart;
    return hunk.oldStart === inverse.newStart && hunk.newStart === inverse.oldStart &&
      hunk.oldCount === inverse.newCount && hunk.newCount === inverse.oldCount &&
      jcs(originOld.slice(oldStart, oldStart + hunk.oldCount)) === jcs(currentNew.slice(inverseNew, inverseNew + inverse.newCount)) &&
      jcs(originNew.slice(newStart, newStart + hunk.newCount)) === jcs(currentOld.slice(inverseOld, inverseOld + inverse.oldCount));
  });
}

function inverseHunks(step: DurabilityHistory, path: string, change: PathChange, line: DurabilityLine,
  origin: string, known: Map<string, DurabilityHistory>): boolean {
  const touched = hunks(change).some((hunk) => hunk.oldCount > 0 && hunk.oldStart <= line.line && line.line < hunk.oldStart + hunk.oldCount);
  if (!touched) return false;
  if (step.inverse?.commit === origin && step.inverse.paths.includes(path)) return true;
  const previous = known.get(origin)?.paths;
  const original = previous?.[path] ?? previous?.[change.renamed_from ?? ""] ?? previous?.[line.origin_path ?? ""];
  return !!original && inverseDurabilityPatch(original, change);
}

function supersedes(heads: DurabilityAttribution[], previous: string | null): boolean {
  return previous !== null && heads.some((item) => item.supersedes === previous);
}

function revisionCycle(items: ReadonlyArray<{ id: string; supersedes: string | null | undefined }>): boolean {
  const byId = new Map(items.map((item) => [item.id, item.supersedes]));
  const done = new Set<string>();
  for (const start of byId.keys()) {
    if (done.has(start)) continue;
    const path = new Set<string>();
    let current: string | null | undefined = start;
    while (current && byId.has(current)) {
      if (path.has(current)) return true;
      if (done.has(current)) break;
      path.add(current);
      current = byId.get(current);
    }
    for (const id of path) done.add(id);
  }
  return false;
}

function integrationGap(state: DurabilityState, commit: string): void {
  if (state.gaps.some((gap) => gap.reason === "lineage-unavailable" && gap.from_commit === commit && gap.to_commit === commit && gap.path === null)) return;
  state.gaps.push({ from_commit: commit, to_commit: commit, path: null, reason: "lineage-unavailable",
    uncertain_lines: state.commits[commit]?.added_lines ?? null });
}

function receiptChain(head: DurabilityIntegration, byId: Map<string, DurabilityIntegration>): boolean {
  const visited = new Set<string>();
  let current: DurabilityIntegration | undefined = head;
  while (current) {
    const id = current.revision ?? current.integrated_at ?? "";
    if (visited.has(id)) return false;
    visited.add(id);
    if (!current.supersedes) return true;
    current = byId.get(current.supersedes);
  }
  return false;
}

export function retainDurability(state: DurabilityState, asOf: string): DurabilityState {
  const cutoff = Date.parse(asOf) - 60 * day;
  const next = structuredClone(state);
  for (const [sha, commit] of Object.entries(next.commits)) {
    const time = commit.integrated_at ? Date.parse(commit.integrated_at) : Number.NaN;
    if (Number.isFinite(time) && time < cutoff && !Object.values(next.open_lines).some((lines) =>
      lines.some((line) => line.origin_commit === sha))) {
      if (!next.outcomes.some((outcome) => outcome.origin_commit === sha)) delete next.commits[sha];
    }
  }
  return next;
}

export function durabilityFixture(input: {
  as_of: string; cohorts: DurabilityCohortInput[];
  rewrites?: Array<{ line: number; origin_commit: string; rewritten_at: string; old_path?: string; path?: string }>;
  reverts?: Array<{ line: number; origin_commit: string; reverted_at: string }>;
}): { status: string; rewritten: number; reverted: number; uncertain_lines: number | null; cohort_count: number; depends_on?: string; rename_rewrite?: boolean } {
  const state = emptyDurabilityState();
  for (const cohort of input.cohorts) {
    const commit = cohort.origin_commit;
    state.commits[commit] = { integrated_at: cohort.integrated_at ?? null,
      time_source: cohort.integrated_at ? "git" : null, work_id: cohort.work_id ?? null,
      agent_definition: cohort.agent_definition ?? null, work_type: cohort.work_type ?? null,
      attribution_revision: cohort.attribution_revision ?? null, added_lines: cohort.open_lines?.length ?? 0 };
    if (cohort.integrated_at == null && cohort.late_receipt_at != null) integrationGap(state, commit);
    if (cohort.late_attribution) {
      const prior = cohort.attribution_revision ?? cohort.open_lines?.find((line) => line.attribution_revision)?.attribution_revision ?? null;
      if (prior && prior !== cohort.late_attribution.attribution_revision && cohort.late_attribution.supersedes !== prior) {
        state.commits[commit]!.attribution_revision = null;
        state.gaps.push({ from_commit: commit, to_commit: commit, path: null, reason: "attribution-conflict",
          uncertain_lines: cohort.open_lines?.length ?? null });
      } else {
        state.commits[commit]!.agent_definition = cohort.late_attribution.agent_definition;
        state.commits[commit]!.attribution_revision = cohort.late_attribution.attribution_revision;
      }
    }
    const path = cohort.path ?? `fixture/${commit}`;
    state.open_lines[path] = (cohort.open_lines ?? []).map((line) => ({ ...line, origin_path: path, origin_line: line.line }));
    if (cohort.changed_lines && cohort.changed_lines > 20_000) {
      state.gaps.push({ from_commit: commit, to_commit: commit, path, reason: "oversize-path", uncertain_lines: cohort.changed_lines });
    }
    if (cohort.commit_count && cohort.commit_count > 250) {
      state.gaps.push({ from_commit: commit, to_commit: commit, path: null, reason: "lineage-unavailable", uncertain_lines: null });
    }
    if (cohort.open_lines?.some((line) => line.attribution_revision && cohort.attribution_revision && line.attribution_revision !== cohort.attribution_revision)) {
      state.gaps.push({ from_commit: commit, to_commit: commit, path: null, reason: "attribution-conflict", uncertain_lines: cohort.open_lines.length });
    }
  }
  for (const rewrite of input.rewrites ?? []) {
    const target = rewrite.origin_commit;
    const line = (input.cohorts.find((cohort) => cohort.origin_commit === target)?.open_lines ?? [])
      .find((entry) => entry.line === rewrite.line);
    if (!line) continue;
    const name = `${target}-rewrite`;
    state.commits[name] = { integrated_at: rewrite.rewritten_at, time_source: "git", work_id: null, agent_definition: null,
      work_type: null, attribution_revision: null, added_lines: 0 };
    state.outcomes.push({ origin_commit: target, origin_path: line.origin_path ?? `fixture/${target}`, origin_line: line.line,
      changed_in: name, kind: "rewritten" });
  }
  for (const revert of input.reverts ?? []) {
    const target = revert.origin_commit;
    const name = `${target}-revert`;
    state.commits[name] = { integrated_at: revert.reverted_at, time_source: "git", work_id: null, agent_definition: null,
      work_type: null, attribution_revision: null, added_lines: 0 };
    state.outcomes.push({ origin_commit: target, origin_path: `fixture/${target}`, origin_line: revert.line,
      changed_in: name, kind: "reverted" });
  }
  const reduced = reduceDurability(state, [], [], input.as_of);
  const view = durabilityView(reduced, input.as_of);
  const uncertain = reduced.cohorts.reduce((sum, item) => sum === null || item.uncertain_lines === null ? null : sum + item.uncertain_lines, 0 as number | null);
  const known = new Set(reduced.cohorts.filter((item) => item.agent_definition !== null)
    .map((item) => JSON.stringify([item.agent_definition, item.work_type])));
  for (const cohort of input.cohorts) {
    if (cohort.agent_definition !== null && cohort.agent_definition !== undefined && cohort.attribution_revision &&
        cohort.open_lines?.some((line) => line.attribution_revision && line.attribution_revision !== cohort.attribution_revision)) {
      known.add(JSON.stringify([cohort.agent_definition, cohort.work_type]));
    }
  }
  return { status: view.status, rewritten: reduced.cohorts.reduce((sum, item) => sum + (item.rewritten_lines ?? 0), 0),
    reverted: reduced.cohorts.reduce((sum, item) => sum + (item.reverted_lines ?? 0), 0), uncertain_lines: uncertain,
    cohort_count: known.size,
    ...(input.rewrites?.some((item) => item.old_path && item.path && item.old_path !== item.path) ? { rename_rewrite: true } : {}) };
}

function logicalLines(text: string | null | undefined): number {
  if (text === null || text === undefined || text.length === 0) return 0;
  const parts = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  return parts.at(-1) === "" ? parts.length - 1 : parts.length;
}

export function advanceDurability(state: DurabilityState | null, history: readonly DurabilityHistory[]): DurabilityState {
  const next = structuredClone(state ?? emptyDurabilityState());
  const known = new Map(state ? originHistory.get(state) : undefined);
  for (const step of history) {
    known.set(step.commit, step);
    if (next.processed_head && step.parent !== next.processed_head) {
      if (next.commits[step.commit]) continue;
      if (step.parent) next.gaps.push({ from_commit: next.processed_head, to_commit: step.commit, path: null, reason: "lineage-unavailable", uncertain_lines: null });
    }
    if (next.commits[step.commit]) { next.processed_head = step.commit; continue; }
    const commit: DurabilityCommit = {
      integrated_at: step.integrated_at, time_source: "git", work_id: step.work_id ?? null,
      agent_definition: step.agent_definition ?? null, work_type: step.work_type ?? null,
      attribution_revision: step.attribution_revision ?? null, added_lines: 0,
    };
    next.commits[step.commit] = commit;
    const revertMatches = [...(step.message ?? "").matchAll(/^This reverts commit ([a-f0-9]{40,64})\.$/gm)];
    const reverts = revertMatches.length === 1 ? revertMatches[0]?.[1] : undefined;
    for (const [path, change] of Object.entries(step.paths ?? {})) {
      const source = change.renamed_from ?? path;
      const old = next.open_lines[source] ?? [];
      const oldCount = logicalLines(change.old);
      const newCount = logicalLines(change.current);
      const oversize = change.oversized || oldCount > 20_000 || newCount > 20_000;
      if (oversize || change.binary) {
        next.gaps.push({ from_commit: step.parent, to_commit: step.commit, path, reason: change.binary ? "lineage-unavailable" : "oversize-path",
          uncertain_lines: old.length || (change.binary ? null : Math.max(oldCount, newCount)) });
        continue;
      }
      if (change.renamed_from && change.renamed_from !== path) delete next.open_lines[source];
      if (change.current === null) {
        for (const line of old) {
          const outcome: DurabilityOutcome = { origin_commit: line.origin_commit, origin_path: originPath(line, source),
                origin_line: line.origin_line ?? line.line, changed_in: step.commit,
                kind: reverts === line.origin_commit && inverseHunks(step, path, change, line, line.origin_commit, known) ? "reverted" : "rewritten" };
          if (!outcomeSeen(next, outcome)) next.outcomes.push(outcome);
        }
        delete next.open_lines[path];
        continue;
      }
      const hunks = change.hunks ?? (change.old === undefined || change.old === null ? [{ oldStart: 0, oldCount: 0, newStart: 1, newCount }] : []);
      if (change.old !== undefined && change.old !== null && change.current !== undefined && change.current !== null &&
        change.old !== change.current && !change.hunks?.length) {
        next.gaps.push({ from_commit: step.parent, to_commit: step.commit, path, reason: "lineage-unavailable", uncertain_lines: null });
        continue;
      }
      const removed = new Set<number>();
      const inserted = new Set<number>();
      const offsets: Array<{ old: number; delta: number }> = [];
      let offset = 0;
      for (const hunk of hunks) {
        const begin = hunk.oldCount === 0 ? hunk.oldStart + 1 : hunk.oldStart;
        for (let index = 0; index < hunk.oldCount; index++) removed.add(begin + index);
        for (let index = 0; index < hunk.newCount; index++) inserted.add(hunk.newStart + index);
        offset += hunk.newCount - hunk.oldCount;
        offsets.push({ old: begin + hunk.oldCount, delta: offset });
      }
      const current: DurabilityLine[] = [];
      for (const line of old) {
        if (removed.has(line.line)) {
          const outcome: DurabilityOutcome = { origin_commit: line.origin_commit, origin_path: originPath(line, source),
            origin_line: line.origin_line ?? line.line, changed_in: step.commit,
            kind: reverts === line.origin_commit && inverseHunks(step, path, change, line, line.origin_commit, known) ? "reverted" : "rewritten" };
          if (!outcomeSeen(next, outcome)) next.outcomes.push(outcome);
          continue;
        }
        const delta = offsets.filter((entry) => entry.old <= line.line).at(-1)?.delta ?? 0;
        current.push({ ...line, line: line.line + delta });
      }
      for (const line of inserted) {
        current.push({ line, origin_commit: step.commit, origin_path: path, origin_line: line, integrated_at: step.integrated_at });
        commit.added_lines = (commit.added_lines ?? 0) + 1;
      }
      if ((change.old === undefined || change.old === null) && !hunks.length) {
        for (let line = 1; line <= newCount; line++) {
          current.push({ line, origin_commit: step.commit, origin_path: path, origin_line: line, integrated_at: step.integrated_at });
          commit.added_lines = (commit.added_lines ?? 0) + 1;
        }
        if ((change.old === undefined || change.old === null) && change.current !== undefined && change.current !== null) {
          for (let line = 1; line <= newCount; line++) {
            if (current.some((entry) => entry.line === line)) continue;
            current.push({ line, origin_commit: step.commit, origin_path: path, origin_line: line, integrated_at: step.integrated_at });
            commit.added_lines = (commit.added_lines ?? 0) + 1;
          }
        }
      }
      if (current.length) next.open_lines[path] = current.sort((left, right) => left.line - right.line);
      else delete next.open_lines[path];
    }
    next.processed_head = step.commit;
  }
  originHistory.set(next, known);
  return next;
}

export function reduceDurability(
  state: DurabilityState | null,
  integrations: readonly DurabilityIntegration[] = [],
  attribution: readonly DurabilityAttribution[] = [],
  asOf: string | Date = new Date(),
): { state: DurabilityState; cohorts: DurabilityCohort[]; gaps: DurabilityGap[] } {
  const now = typeof asOf === "string" ? asOf : asOf.toISOString();
  const cutoff = Date.parse(now);
  if (!Number.isFinite(cutoff)) throw new Error("invalid durability as_of");
  const next = structuredClone(state ?? emptyDurabilityState());
  next.as_of = now;
  const receipts = new Map<string, DurabilityIntegration[]>();
  for (const receipt of integrations.filter((item) => item.accepted !== false)) {
    const group = receipts.get(receipt.commit) ?? [];
    group.push(receipt);
    receipts.set(receipt.commit, group);
  }
  for (const [sha, group] of receipts) {
    const commit = next.commits[sha];
    if (!commit) continue;
    let invalid = false;
    const hasTime = (receipt: DurabilityIntegration) => receipt.integrated_at !== null && Number.isFinite(Date.parse(receipt.integrated_at));
    const matching = (receipt: DurabilityIntegration) => receipt.work_id == null || commit.work_id === null || receipt.work_id === commit.work_id;
    if (group.some((receipt) => matching(receipt) && !hasTime(receipt)) && !group.some((receipt) => matching(receipt) && hasTime(receipt))) {
      commit.integrated_at = null;
      commit.time_source = null;
    }
    const applicable = group.filter((receipt) => {
      if (receipt.work_id !== undefined && receipt.work_id !== null && commit.work_id !== null && commit.work_id !== receipt.work_id) {
        integrationGap(next, sha);
        invalid = true;
        return false;
      }
      if (!hasTime(receipt)) { integrationGap(next, sha); invalid = true; return false; }
      return true;
    });
    const byId = new Map<string, DurabilityIntegration>();
    for (const receipt of ordered(applicable, (item) => item.revision ?? item.integrated_at ?? "")) {
      const id = receipt.revision ?? receipt.integrated_at ?? "";
      if (byId.has(id) && jcs(byId.get(id)) !== jcs(receipt)) { integrationGap(next, sha); invalid = true; continue; }
      byId.set(id, receipt);
    }
    const superseded = new Set(applicable.map((item) => item.supersedes).filter((value): value is string => typeof value === "string"));
    const heads = [...byId.values()].filter((item) => !superseded.has(item.revision ?? item.integrated_at ?? ""));
    const workIds = new Set(applicable.map((item) => item.work_id).filter((value): value is string => typeof value === "string"));
    if (commit.work_id === null && workIds.size > 1) { integrationGap(next, sha); continue; }
    const head = heads[0];
    if (heads.length !== 1 || !head || !receiptChain(head, byId) ||
      revisionCycle(applicable.map((item) => ({ id: item.revision ?? item.integrated_at ?? "", supersedes: item.supersedes })))) {
      integrationGap(next, sha);
      continue;
    }
    if (commit.time_source === "receipt" && commit.integrated_at !== head.integrated_at && !head.supersedes) {
      integrationGap(next, sha);
      continue;
    }
    const workId = workIds.values().next().value;
    if (commit.work_id === null && workIds.size === 1 && workId !== undefined) commit.work_id = workId;
    commit.integrated_at = head.integrated_at;
    commit.time_source = "receipt";
    if (!invalid && head.supersedes) {
      next.gaps = next.gaps.filter((gap) => gap.reason !== "lineage-unavailable" || gap.from_commit !== sha || gap.to_commit !== sha || gap.path !== null);
    }
  }
  const attributionGroups = new Map<string, DurabilityAttribution[]>();
  for (const item of attribution.filter((item) => item.accepted !== false)) {
    const list = attributionGroups.get(item.commit) ?? [];
    list.push(item);
    attributionGroups.set(item.commit, list);
  }
  for (const [sha, revisions] of attributionGroups) {
    const commit = next.commits[sha];
    if (!commit) continue;
    const applicable = revisions.filter((item) => item.work_id === undefined || item.work_id === null || commit.work_id === null || item.work_id === commit.work_id);
    const workIds = new Set(applicable.map((item) => item.work_id).filter((value): value is string => typeof value === "string"));
    if (commit.work_id === null && workIds.size > 1) {
      commit.attribution_revision = null;
      if (!next.gaps.some((gap) => gap.reason === "attribution-conflict" && gap.from_commit === sha)) {
        next.gaps.push({ from_commit: sha, to_commit: sha, path: null, reason: "attribution-conflict", uncertain_lines: commit.added_lines });
      }
      continue;
    }
    if (!applicable.length) {
      if (!next.gaps.some((gap) => gap.reason === "attribution-conflict" && gap.from_commit === sha)) {
        next.gaps.push({ from_commit: sha, to_commit: sha, path: null, reason: "attribution-conflict", uncertain_lines: commit.added_lines });
      }
      continue;
    }
    const byId = new Map(applicable.map((item) => [item.revision, item]));
    const superseded = new Set(applicable.map((item) => item.supersedes).filter((value): value is string => typeof value === "string"));
    const heads = [...byId.values()].filter((item) => !superseded.has(item.revision));
    const conflict = next.gaps.some((gap) => gap.reason === "attribution-conflict" && gap.from_commit === sha);
    const head = heads[0];
    if (heads.length === 1 && head && !revisionCycle(applicable.map((item) => ({ id: item.revision, supersedes: item.supersedes })))) {
      const prior = commit.attribution_revision;
      if (head.supersedes && !byId.has(head.supersedes) && head.supersedes !== prior ||
          !head.supersedes && prior && prior !== head.revision && !byId.has(prior) ||
          conflict && !head.supersedes && prior !== head.revision) {
        commit.attribution_revision = null;
        if (!next.gaps.some((gap) => gap.reason === "attribution-conflict" && gap.from_commit === sha)) {
          next.gaps.push({ from_commit: sha, to_commit: sha, path: null, reason: "attribution-conflict", uncertain_lines: commit.added_lines });
        }
        continue;
      }
      next.gaps = next.gaps.filter((gap) => gap.reason !== "attribution-conflict" || gap.from_commit !== sha);
      if (commit.work_id === null && workIds.size === 1) commit.work_id = workIds.values().next().value ?? null;
      commit.agent_definition = head.agent_definition;
      if (head.work_type !== undefined) commit.work_type = head.work_type;
      commit.attribution_revision = head.revision;
    } else {
      commit.attribution_revision = null;
      if (!next.gaps.some((gap) => gap.reason === "attribution-conflict" && gap.from_commit === sha)) {
        next.gaps.push({ from_commit: sha, to_commit: sha, path: null, reason: "attribution-conflict", uncertain_lines: commit.added_lines });
      }
    }
  }
  for (const lines of Object.values(next.open_lines)) {
    for (const line of lines) {
      const commit = next.commits[line.origin_commit];
      if (commit?.integrated_at) line.integrated_at = commit.integrated_at;
    }
  }
  const cohorts = new Map<string, DurabilityCohort>();
  const get = (agent: string | null, work: string | null): DurabilityCohort => {
    const key = JSON.stringify([agent, work]);
    let value = cohorts.get(key);
    if (!value) {
      value = { agent_definition: agent, work_type: work, eligible_lines: 0, rewritten_lines: 0, reverted_lines: 0, uncertain_lines: 0 };
      cohorts.set(key, value);
    }
    return value;
  };
  const inWindow = (time: string | null): boolean => {
    const value = Date.parse(time ?? "");
    return Number.isFinite(value) && value >= cutoff - 60 * day && value <= cutoff - 30 * day;
  };
  const eligible = new Map<string, DurabilityCohort>();
  const positions = new Map(Object.keys(next.commits).map((sha, index) => [sha, index]));
  for (const [sha, commit] of Object.entries(next.commits)) {
    if (!inWindow(commit.integrated_at)) continue;
    const known = commit.agent_definition !== null;
    const conflict = next.gaps.some((gap) => gap.reason === "attribution-conflict" && gap.from_commit === sha);
    if (commit.added_lines === 0 && (!known || conflict)) continue;
    const target = get(known && !conflict ? commit.agent_definition : null, known && !conflict ? commit.work_type : null);
    const count = commit.added_lines;
    target.eligible_lines = target.eligible_lines === null || count === null ? null : (target.eligible_lines ?? 0) + count;
    if (!known || conflict) target.uncertain_lines = target.uncertain_lines === null || count === null ? null : (target.uncertain_lines ?? 0) + count;
    eligible.set(sha, target);
  }
  const seen = new Set<string>();
  for (const outcome of next.outcomes) {
    const key = lineKey(outcome);
    if (seen.has(key)) continue;
    seen.add(key);
    const target = eligible.get(outcome.origin_commit);
    const origin = next.commits[outcome.origin_commit]?.integrated_at;
    const changed = next.commits[outcome.changed_in]?.integrated_at;
    if (!target || !origin || !changed) continue;
    const age = Date.parse(changed) - Date.parse(origin);
    if (!Number.isFinite(age) || age > 30 * day) continue;
    if (age < 0) {
      const originPosition = positions.get(outcome.origin_commit), changedPosition = positions.get(outcome.changed_in);
      if (originPosition === undefined || changedPosition === undefined || changedPosition <= originPosition) continue;
    }
    if (outcome.kind === "reverted") target.reverted_lines = (target.reverted_lines ?? 0) + 1;
    else target.rewritten_lines = (target.rewritten_lines ?? 0) + 1;
  }
  const uniqueGaps = new Map<string, DurabilityGap>();
  for (const gap of next.gaps) uniqueGaps.set(JSON.stringify([gap.from_commit, gap.to_commit, gap.path, gap.reason]), gap);
  next.gaps = [...uniqueGaps.values()];
  for (const gap of next.gaps) {
    if (gap.reason === "attribution-conflict" || gap.reason === "lineage-unavailable") {
      const target = get(null, null);
      if (gap.reason === "lineage-unavailable" || !gap.from_commit || !eligible.has(gap.from_commit)) {
        target.uncertain_lines = gap.uncertain_lines === null ? null : (target.uncertain_lines ?? 0) + gap.uncertain_lines;
      }
    } else if (gap.uncertain_lines !== null && gap.from_commit) {
      const commit = next.commits[gap.from_commit];
      const target = get(commit?.agent_definition ?? null, commit?.work_type ?? null);
      target.uncertain_lines = (target.uncertain_lines ?? 0) + gap.uncertain_lines;
    } else {
      const target = get(null, null);
      target.uncertain_lines = null;
    }
  }
  next.gaps.sort((left, right) => ascii(left.from_commit ?? "", right.from_commit ?? "") ||
    ascii(left.to_commit ?? "", right.to_commit ?? "") || ascii(left.path ?? "", right.path ?? "") || ascii(left.reason, right.reason));
  const groups = [...cohorts.values()].sort((left, right) =>
    nullableText(left.agent_definition, right.agent_definition) || nullableText(left.work_type, right.work_type));
  return { state: next, cohorts: groups, gaps: next.gaps };
}

export function durabilityView(reduced: ReturnType<typeof reduceDurability>, asOf: string): DurabilityView {
  const incomplete = reduced.gaps.some((gap) => gap.reason === "lineage-unavailable" || gap.reason === "attribution-conflict") ||
    reduced.cohorts.some((cohort) => cohort.agent_definition === null && cohort.work_type === null &&
      (cohort.eligible_lines ?? 0) > 0);
  const uncertain = reduced.gaps.length > 0;
  const cutoff = Date.parse(asOf);
  const unknown = Object.entries(reduced.state.commits).filter(([sha, commit]) => {
    const time = Date.parse(commit.integrated_at ?? "");
    return Number.isFinite(time) && time >= cutoff - 60 * day && time <= cutoff - 30 * day &&
      (commit.added_lines === null || commit.added_lines > 0) && (commit.agent_definition === null ||
        reduced.gaps.some((gap) => gap.reason === "attribution-conflict" && gap.from_commit === sha));
  }).length;
  return { as_of: asOf, processed_head: reduced.state.processed_head, status: incomplete ? "incomplete" : uncertain ? "uncertain" : "holding",
    complete: !incomplete && !uncertain, cohorts: reduced.cohorts, gaps: reduced.gaps, unknown_author_commits: unknown };
}
