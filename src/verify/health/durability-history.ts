import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { catFileBatch, git, pinCommit, readBlobsById } from "../../core/git.js";
import {
  DURABILITY_PROVISIONAL,
  emptyDurabilityState,
  sortDurabilityGaps,
  type DurabilityAttribution,
  type DurabilityGap,
  type DurabilityOpenLine,
  type DurabilityOutcome,
  type DurabilityReceipt,
  type DurabilityState,
} from "./durability.js";

type DiffHunk = {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  removed: string[];
  added: string[];
};

type DiffChange = {
  status: string;
  before: string | null;
  after: string | null;
  oldMode: string;
  newMode: string;
  oldId: string | null;
  newId: string | null;
  beforeLines: number | null;
  afterLines: number | null;
  binary: boolean;
  hunks: DiffHunk[];
};

type HistoryPage = {
  commits: string[];
  complete: boolean;
};

export type DurabilityEvidence = {
  integrations: DurabilityReceipt[];
  attribution: DurabilityAttribution[];
};

export type DurabilityHistoryOptions = {
  cwd: string;
  head: string;
  asOf: string;
  state?: DurabilityState;
};

const GIT_ENV: NodeJS.ProcessEnv = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_ATTR_NOSYSTEM: "1",
  GIT_CONFIG_COUNT: "0",
  GIT_CONFIG_PARAMETERS: undefined,
  GIT_DIFF_OPTS: undefined,
  GIT_EXTERNAL_DIFF: undefined,
  LC_ALL: "C",
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function exactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
): boolean {
  const keys = Object.keys(value).sort();
  const expected = [...required].sort();
  return keys.length === expected.length &&
    keys.every((key, index) => key === expected[index]);
}

function validNullableText(value: unknown): boolean {
  return value === null || typeof value === "string";
}

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function validDurabilityState(value: unknown): value is DurabilityState {
  if (!record(value) || !exactKeys(value, [
    "schema_version",
    "processed_head",
    "as_of",
    "commits",
    "open_lines",
    "outcomes",
    "gaps",
  ])) return false;
  if (
    value.schema_version !== 1 ||
    !(value.processed_head === null || typeof value.processed_head === "string") ||
    !validTimestamp(value.as_of) ||
    !record(value.commits) ||
    !record(value.open_lines) ||
    !Array.isArray(value.outcomes) ||
    !Array.isArray(value.gaps)
  ) return false;
  for (const commit of Object.values(value.commits)) {
    if (!record(commit) || !exactKeys(commit, [
      "integrated_at",
      "time_source",
      "work_id",
      "agent_definition",
      "work_type",
      "attribution_revision",
    ])) return false;
    if (
      !validTimestamp(commit.integrated_at) ||
      (commit.time_source !== "receipt" && commit.time_source !== "git") ||
      !validNullableText(commit.work_id) ||
      !validNullableText(commit.agent_definition) ||
      !validNullableText(commit.work_type) ||
      !validNullableText(commit.attribution_revision)
    ) return false;
  }
  for (const lines of Object.values(value.open_lines)) {
    if (!Array.isArray(lines)) return false;
    for (const line of lines) {
      if (!record(line) || !exactKeys(line, [
        "line",
        "origin_commit",
        "origin_path",
        "origin_line",
        "integrated_at",
      ])) return false;
      if (
        !Number.isInteger(line.line) ||
        Number(line.line) < 1 ||
        typeof line.origin_commit !== "string" ||
        typeof line.origin_path !== "string" ||
        !Number.isInteger(line.origin_line) ||
        Number(line.origin_line) < 1 ||
        !validTimestamp(line.integrated_at)
      ) return false;
    }
  }
  for (const outcome of value.outcomes) {
    if (!record(outcome) || !exactKeys(outcome, [
      "origin_commit",
      "origin_path",
      "origin_line",
      "changed_in",
      "kind",
    ])) return false;
    if (
      typeof outcome.origin_commit !== "string" ||
      typeof outcome.origin_path !== "string" ||
      !Number.isInteger(outcome.origin_line) ||
      Number(outcome.origin_line) < 1 ||
      typeof outcome.changed_in !== "string" ||
      (outcome.kind !== "rewritten" && outcome.kind !== "reverted")
    ) return false;
  }
  for (const item of value.gaps) {
    if (!record(item) || !exactKeys(item, [
      "from_commit",
      "to_commit",
      "path",
      "reason",
      "uncertain_lines",
    ])) return false;
    if (
      typeof item.from_commit !== "string" ||
      typeof item.to_commit !== "string" ||
      !(item.path === null || typeof item.path === "string") ||
      typeof item.reason !== "string" ||
      !(item.uncertain_lines === null ||
        (Number.isInteger(item.uncertain_lines) && Number(item.uncertain_lines) >= 0))
    ) return false;
  }
  return true;
}

function logicalLines(blob: Buffer): number {
  if (blob.length === 0) return 0;
  let count = 0;
  for (const byte of blob) if (byte === 10) count += 1;
  if (blob[blob.length - 1] !== 10) count += 1;
  return count;
}

function rawChanges(raw: string): DiffChange[] {
  const fields = raw.split("\0");
  const changes: DiffChange[] = [];
  for (let index = 0; index < fields.length; ) {
    const header = fields[index++];
    if (!header) break;
    const match = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]+) ([0-9a-f]+) ([A-Z][0-9]*)$/.exec(
      header,
    );
    const firstPath = fields[index++];
    if (!match?.[5] || !firstPath) throw new Error("invalid git diff metadata");
    const status = match[5];
    const kind = status[0];
    const before = kind === "A" ? null : firstPath;
    const after = kind === "D" ? null : kind === "R" || kind === "C" ? fields[index++] : firstPath;
    if (kind !== "D" && !after) throw new Error("invalid git rename metadata");
    changes.push({
      status,
      before,
      after: after ?? null,
      oldMode: match[1] ?? "",
      newMode: match[2] ?? "",
      oldId: /^0+$/.test(match[3] ?? "") ? null : (match[3] ?? null),
      newId: /^0+$/.test(match[4] ?? "") ? null : (match[4] ?? null),
      beforeLines: null,
      afterLines: null,
      binary: false,
      hunks: [],
    });
  }
  return changes;
}

function attachPatch(patch: string, changes: DiffChange[]): void {
  let changeIndex = -1;
  let hunk: DiffHunk | null = null;
  let deletedTypeChange = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      if (!deletedTypeChange) changeIndex += 1;
      deletedTypeChange = false;
      hunk = null;
      continue;
    }
    const change = changes[changeIndex];
    if (change?.status === "T" && line.startsWith("deleted file mode ")) {
      deletedTypeChange = true;
    }
    if (change?.binary) continue;
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (match) {
      hunk = {
        oldStart: Number(match[1]),
        oldCount: Number(match[2] ?? 1),
        newStart: Number(match[3]),
        newCount: Number(match[4] ?? 1),
        removed: [],
        added: [],
      };
      changes[changeIndex]?.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith("-")) hunk.removed.push(line.slice(1).replace(/\r$/, ""));
    else if (line.startsWith("+")) hunk.added.push(line.slice(1).replace(/\r$/, ""));
  }
  if (changeIndex + 1 !== changes.length) throw new Error("invalid git patch metadata");
}

type CommitChanges = {
  changes: DiffChange[];
  renameLimit: boolean;
};

async function readCommitChanges(
  commit: string,
  parent: string | null,
  cwd: string,
): Promise<CommitChanges> {
  const refs = parent ? [parent, commit] : [commit];
  const common = [
    "-c",
    "core.attributesfile=",
    "-c",
    "diff.algorithm=myers",
    "-c",
    "diff.renames=true",
    "-c",
    "diff.renameLimit=1000",
    "-c",
    "diff.mnemonicPrefix=false",
    "-c",
    "diff.noprefix=false",
    "-c",
    "diff.relative=false",
    "-c",
    "diff.indentHeuristic=true",
    "-c",
    "diff.interHunkContext=0",
  ];
  let renameLimit = false;
  const options = {
    cwd,
    env: GIT_ENV,
    onStderr: (message: string) => {
      if (/rename detection was skipped/.test(message)) renameLimit = true;
    },
  };
  const rawCommand = parent
    ? [...common, "diff", "--no-ext-diff", "--no-textconv", "--submodule=short", "--raw", "-z", "--no-abbrev", "-M50%", ...refs, "--"]
    : [...common, "diff-tree", "--root", "--no-commit-id", "--no-ext-diff", "--no-textconv", "--submodule=short", "--raw", "-z", "--no-abbrev", "-r", "-M50%", commit];
  const patchCommand = parent
    ? [...common, "diff", "--no-ext-diff", "--no-textconv", "--submodule=short", "--patch", "--unified=0", "--inter-hunk-context=0", "--no-color", "--text", "-M50%", ...refs, "--"]
    : [...common, "diff-tree", "--root", "--no-commit-id", "--no-ext-diff", "--no-textconv", "--submodule=short", "--patch", "--unified=0", "--inter-hunk-context=0", "--no-color", "--text", "-r", "-M50%", commit];
  const raw = await git(rawCommand, options);
  if (!raw) return { changes: [], renameLimit };
  const changes = rawChanges(raw);
  const blobs = await readBlobsById(
    changes.flatMap((change) => [
      change.oldMode === "160000" ? null : change.oldId,
      change.newMode === "160000" ? null : change.newId,
    ]).filter((id): id is string => id !== null),
    { cwd, env: GIT_ENV },
  );
  for (const change of changes) {
    const oldBlob = change.oldId ? blobs.get(change.oldId) : undefined;
    const newBlob = change.newId ? blobs.get(change.newId) : undefined;
    change.beforeLines = oldBlob ? logicalLines(oldBlob) : null;
    change.afterLines = newBlob ? logicalLines(newBlob) : null;
    change.binary =
      change.oldMode === "160000" ||
      change.newMode === "160000" ||
      oldBlob?.includes(0) === true ||
      newBlob?.includes(0) === true;
  }
  if (changes.every((change) => change.binary)) return { changes, renameLimit };
  const patch = await git(patchCommand, options);
  if (patch) attachPatch(patch, changes);
  return { changes, renameLimit };
}

async function historyPage(head: string, skip: number, cwd: string): Promise<HistoryPage> {
  const output = await git(
    [
      "rev-list",
      "--first-parent",
      `--skip=${String(skip)}`,
      `--max-count=${String(DURABILITY_PROVISIONAL.historyPageSize + 1)}`,
      head,
    ],
    { cwd, env: GIT_ENV },
  );
  const all = output.split(/\r?\n/).filter(Boolean);
  return {
    commits: all.slice(0, DURABILITY_PROVISIONAL.historyPageSize),
    complete: all.length <= DURABILITY_PROVISIONAL.historyPageSize,
  };
}

async function allFirstParentCommits(head: string, cwd: string): Promise<string[]> {
  const commits: string[] = [];
  for (let skip = 0; ; skip += DURABILITY_PROVISIONAL.historyPageSize) {
    const page = await historyPage(head, skip, cwd);
    commits.push(...page.commits);
    if (page.complete) return commits.reverse();
  }
}

function gap(
  from: string,
  to: string,
  path: string | null,
  reason: string,
  uncertain: number | null,
): DurabilityGap {
  return {
    from_commit: from,
    to_commit: to,
    path,
    reason,
    uncertain_lines: uncertain,
  };
}

function originKey(line: {
  origin_commit: string;
  origin_path: string;
  origin_line: number;
}): string {
  return `${line.origin_commit}\0${line.origin_path}\0${String(line.origin_line)}`;
}

function inverseHunkConfirms(
  originChanges: readonly DiffChange[],
  revertHunk: DiffHunk,
): boolean {
  return originChanges.some((change) =>
    change.hunks.some(
      (hunk) =>
        hunk.added.length === revertHunk.removed.length &&
        hunk.removed.length === revertHunk.added.length &&
        hunk.added.every((line, index) => line === revertHunk.removed[index]) &&
        hunk.removed.every((line, index) => line === revertHunk.added[index]),
    ),
  );
}

function revertTarget(message: string): string | null {
  const matches = message
    .split(/\r?\n/)
    .map((line) => /^This reverts commit ([0-9a-f]{40,64})\.$/.exec(line)?.[1])
    .filter((line): line is string => line !== undefined);
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

function shiftedLines(
  oldLines: readonly DurabilityOpenLine[],
  hunks: readonly DiffHunk[],
  oldLineCount: number,
): { lines: DurabilityOpenLine[]; removed: DurabilityOpenLine[]; hunksByOrigin: Map<string, DiffHunk> } {
  const byLine = new Map(oldLines.map((line) => [line.line, line]));
  const next: DurabilityOpenLine[] = [];
  const removed: DurabilityOpenLine[] = [];
  const hunksByOrigin = new Map<string, DiffHunk>();
  let oldCursor = 1;
  let newCursor = 1;
  for (const hunk of hunks) {
    const oldBegin = hunk.oldCount === 0 ? hunk.oldStart + 1 : hunk.oldStart;
    const newBegin = hunk.newCount === 0 ? hunk.newStart + 1 : hunk.newStart;
    const unchangedCount = oldBegin - oldCursor;
    for (let offset = 0; offset < unchangedCount; offset += 1) {
      const origin = byLine.get(oldCursor + offset);
      if (origin) next.push({ ...origin, line: newCursor + offset });
    }
    for (let line = oldBegin; line < oldBegin + hunk.oldCount; line += 1) {
      const origin = byLine.get(line);
      if (!origin) continue;
      removed.push(origin);
      hunksByOrigin.set(originKey(origin), hunk);
    }
    oldCursor = Math.max(oldCursor, oldBegin + hunk.oldCount);
    newCursor = Math.max(newCursor, newBegin + hunk.newCount);
  }
  for (let line = oldCursor; line <= oldLineCount; line += 1) {
    const origin = byLine.get(line);
    if (origin) next.push({ ...origin, line: newCursor + line - oldCursor });
  }
  return { lines: next, removed, hunksByOrigin };
}

function addOutcome(
  state: DurabilityState,
  outcome: DurabilityOutcome,
  outcomeKeys: Set<string>,
): void {
  const key = `${outcome.origin_commit}\0${outcome.origin_path}\0${String(
    outcome.origin_line,
  )}`;
  if (outcomeKeys.has(key)) return;
  outcomeKeys.add(key);
  state.outcomes.push(outcome);
}

async function applyCommit(
  state: DurabilityState,
  commit: string,
  parent: string | null,
  cwd: string,
  changeCache: Map<string, DiffChange[]>,
  outcomeKeys: Set<string>,
  metadata: CommitMetadata,
  hasChanges: boolean,
): Promise<void> {
  const priorOutcomes = new Map(
    state.outcomes.map((outcome) => [originKey(outcome), outcome]),
  );
  state.commits[commit] = {
    integrated_at: metadata.integratedAt,
    time_source: "git",
    work_id: null,
    agent_definition: null,
    work_type: null,
    attribution_revision: null,
  };
  if (!hasChanges) {
    changeCache.set(commit, []);
    return;
  }
  const read = await readCommitChanges(commit, parent, cwd);
  const changes = read.changes;
  changeCache.set(commit, changes);
  if (read.renameLimit) {
    state.gaps.push(gap(parent ?? "", commit, null, "rename-limit", null));
  }
  const target = revertTarget(metadata.message);
  if (target && !changeCache.has(target)) {
    const pinnedTarget = await pinCommit(target, {
      cwd,
      env: GIT_ENV,
    }).catch(() => null);
    if (pinnedTarget) {
      const targetParent = (
        await git(["rev-parse", "--verify", `${pinnedTarget}^1`], {
          cwd,
          env: GIT_ENV,
        }).catch(() => "")
      ).trim();
      changeCache.set(
        pinnedTarget,
        (await readCommitChanges(pinnedTarget, targetParent || null, cwd)).changes,
      );
    }
  }

  const previousOpen = new Map(Object.entries(state.open_lines));
  const stagedOpen = new Map<string, DurabilityOpenLine[]>();
  for (const change of changes) {
    if (change.before) delete state.open_lines[change.before];
  }
  for (const change of changes) {
    const oldPath = change.before;
    const newPath = change.after;
    const stepPath = newPath ?? oldPath;
    const oldLines = oldPath ? (previousOpen.get(oldPath) ?? []) : [];
    const beforeCount = change.beforeLines ?? Math.max(0, ...oldLines.map(({ line }) => line));
    const oversized =
      (change.beforeLines !== null &&
        change.beforeLines > DURABILITY_PROVISIONAL.maxLogicalLines) ||
      (change.afterLines !== null &&
        change.afterLines > DURABILITY_PROVISIONAL.maxLogicalLines);

    if (change.binary) {
      if (newPath) stagedOpen.set(newPath, oldLines);
      state.gaps.push(
        gap(parent ?? "", commit, stepPath, "binary-lineage", null),
      );
      continue;
    }

    const shifted = shiftedLines(oldLines, change.hunks, beforeCount);
    const next = shifted.lines;
    if (newPath) {
      for (const hunk of change.hunks) {
        for (let offset = 0; offset < hunk.newCount; offset += 1) {
          next.push({
            line: hunk.newStart + offset,
            origin_commit: commit,
            origin_path: newPath,
            origin_line: hunk.newStart + offset,
            integrated_at: state.commits[commit]?.integrated_at ?? "",
          });
        }
      }
    }

    for (const origin of shifted.removed) {
      let kind: DurabilityOutcome["kind"] = "rewritten";
      const hunk = shifted.hunksByOrigin.get(originKey(origin));
      if (target === origin.origin_commit && hunk) {
        const originChanges = changeCache.get(target) ?? [];
        if (inverseHunkConfirms(originChanges, hunk)) kind = "reverted";
      }
      addOutcome(state, {
        origin_commit: origin.origin_commit,
        origin_path: origin.origin_path,
        origin_line: origin.origin_line,
        changed_in: commit,
        kind,
      }, outcomeKeys);
    }

    if (oversized) {
      const removedByPath = new Map<string, Set<string>>();
      for (const origin of shifted.removed) {
        const priorOutcome = priorOutcomes.get(originKey(origin));
        const alreadyUncertain = state.gaps.some(
          (item) =>
            item.reason === "oversize-path" &&
            item.uncertain_lines !== 0 &&
            item.path === origin.origin_path &&
            (item.to_commit === origin.origin_commit ||
              item.to_commit === priorOutcome?.changed_in),
        );
        if (alreadyUncertain) continue;
        const identities = removedByPath.get(origin.origin_path) ?? new Set();
        identities.add(originKey(origin));
        removedByPath.set(origin.origin_path, identities);
      }
      const affectedByPath = new Map<string, number | null>();
      const addAffected = (affectedPath: string | null, count: number | null) => {
        if (!affectedPath) return;
        const current = affectedByPath.get(affectedPath);
        if (current === null || count === null) affectedByPath.set(affectedPath, null);
        else affectedByPath.set(affectedPath, (current ?? 0) + count);
      };
      for (const [originPath, identities] of removedByPath) {
        addAffected(originPath, identities.size);
      }
      const added = change.hunks.reduce(
        (count, hunk) => count + hunk.newCount,
        0,
      );
      if (added > 0) addAffected(newPath, added);
      const removed = change.hunks.reduce(
        (count, hunk) => count + hunk.oldCount,
        0,
      );
      const knownRemoved = shifted.removed.length;
      if (removed > knownRemoved) {
        addAffected(oldPath ?? stepPath, null);
      }
      if (affectedByPath.size === 0) {
        affectedByPath.set(stepPath ?? "", 0);
      }
      for (const [affectedPath, count] of affectedByPath) {
        state.gaps.push(
          gap(parent ?? "", commit, affectedPath, "oversize-path", count),
        );
      }
    }
    if (newPath) {
      const deduped = new Map(next.map((line) => [originKey(line), line]));
      stagedOpen.set(newPath, [...deduped.values()].sort(
        (left, right) => left.line - right.line,
      ));
    }
  }
  for (const [filename, lines] of stagedOpen) state.open_lines[filename] = lines;
  state.gaps = sortDurabilityGaps(state.gaps);
}

async function canIncrement(state: DurabilityState, head: string, cwd: string): Promise<boolean> {
  if (!state.processed_head) return false;
  return git(["merge-base", "--is-ancestor", state.processed_head, head], {
    cwd,
    env: GIT_ENV,
  })
    .then(() => true)
    .catch(() => false);
}

export async function readDurabilityHistory(
  options: DurabilityHistoryOptions,
): Promise<DurabilityState> {
  const head = await pinCommit(options.head, { cwd: options.cwd, env: GIT_ENV });
  const supplied = options.state;
  const commits = await allFirstParentCommits(head, options.cwd);
  const suppliedHead = supplied?.processed_head;
  const incremental = Boolean(
    supplied &&
      suppliedHead &&
      commits.includes(suppliedHead) &&
      await canIncrement(supplied, head, options.cwd),
  );
  const state: DurabilityState = supplied && incremental
    ? JSON.parse(JSON.stringify(supplied)) as DurabilityState
    : emptyDurabilityState(options.asOf);
  if (supplied && !incremental) {
    state.gaps.push(
      gap(
        supplied.processed_head ?? "",
        head,
        null,
        "non-ancestor-history-rebuild",
        null,
      ),
    );
  }
  const metadata = await readCommitMetadata(head, options.cwd);
  const changedCommits = await readChangedCommits(head, options.cwd);
  const processedHead = supplied?.processed_head;
  const index = incremental && processedHead
    ? commits.indexOf(processedHead) + 1
    : 0;
  const changeCache = new Map<string, DiffChange[]>();
  const outcomeKeys = new Set(
    state.outcomes.map(
      (item) =>
        `${item.origin_commit}\0${item.origin_path}\0${String(item.origin_line)}`,
    ),
  );
  const parentOf = new Map<string, string | null>();
  for (let position = 0; position < commits.length; position += 1) {
    const commit = commits[position];
    if (commit) parentOf.set(commit, commits[position - 1] ?? null);
  }
  for (const commit of commits.slice(index)) {
    if (!commit) continue;
    const commitMetadata = metadata.get(commit);
    if (!commitMetadata) throw new Error(`missing git metadata for ${commit}`);
    await applyCommit(
      state,
      commit,
      parentOf.get(commit) ?? null,
      options.cwd,
      changeCache,
      outcomeKeys,
      commitMetadata,
      changedCommits.has(commit),
    );
  }
  if (
    (await git(["rev-parse", "--is-shallow-repository"], {
      cwd: options.cwd,
      env: GIT_ENV,
    })).trim() === "true"
  ) {
    state.gaps = state.gaps.filter(
      (item) =>
        item.reason !== "missing-span" ||
        item.path !== null,
    );
    state.gaps.push(gap(
      commits[0] ?? "",
      head,
      null,
      "missing-span",
      null,
    ));
  }
  state.processed_head = head;
  state.as_of = new Date(options.asOf).toISOString();
  state.gaps = sortDurabilityGaps(state.gaps);
  return state;
}

type CommitMetadata = {
  integratedAt: string;
  message: string;
};

async function readCommitMetadata(
  head: string,
  cwd: string,
): Promise<Map<string, CommitMetadata>> {
  const output = await git(
    [
      "log",
      "--first-parent",
      "--reverse",
      "--format=%x1e%H%x1f%cI%x1f%B",
      head,
    ],
    { cwd, env: GIT_ENV },
  );
  const metadata = new Map<string, CommitMetadata>();
  for (const section of output.split("\x1e").slice(1)) {
    const fields = section.replace(/^\r?\n/, "").split("\x1f", 3);
    const commit = fields[0]?.trim();
    const date = fields[1]?.trim();
    if (!commit || !date || !Number.isFinite(Date.parse(date))) {
      throw new Error("invalid git commit metadata");
    }
    metadata.set(commit, {
      integratedAt: new Date(date).toISOString(),
      message: fields[2]?.replace(/\0/g, "").trim() ?? "",
    });
  }
  return metadata;
}

async function readChangedCommits(
  head: string,
  cwd: string,
): Promise<Set<string>> {
  const output = await git(
    [
      "log",
      "--first-parent",
      "--reverse",
      "--format=%x1e%H%x00",
      "--name-only",
      "-z",
      head,
    ],
    { cwd, env: GIT_ENV },
  );
  const changed = new Set<string>();
  for (const section of output.split("\x1e").slice(1)) {
    const separator = section.indexOf("\0");
    if (separator < 0) throw new Error("invalid git changed-path metadata");
    const commit = section.slice(0, separator).replace(/\r?\n/g, "").trim();
    const paths = section
      .slice(separator + 1)
      .split("\0")
      .filter((value) => value.replace(/\r?\n/g, "").length > 0);
    if (commit && paths.length > 0) changed.add(commit);
  }
  return changed;
}

function eventPayload(value: Record<string, unknown>): Record<string, unknown> {
  return record(value.data) ? value.data : value.payload && record(value.payload) ? value.payload : value;
}

function evidenceFromRecord(value: unknown): DurabilityEvidence {
  if (!record(value)) return { integrations: [], attribution: [] };
  const payload = eventPayload(value);
  const kind = text(value.type) ?? text(value.kind) ?? text(payload.type);
  const integrationCommit =
    text(payload.integration_commit) ?? text(value.integration_commit) ?? text(payload.commit);
  const at =
    text(payload.recorded_at) ??
    text(payload.integrated_at) ??
    text(value.integrated_at) ??
    text(value.recorded_at) ??
    text(value.time);
  const workId = text(payload.work_id) ?? text(value.work_id) ?? text(value.work);
  const integrations: DurabilityReceipt[] =
    kind === "work.integrated"
      ? [{
        ...(integrationCommit ? { integration_commit: integrationCommit } : {}),
        work_id: workId ?? null,
        ...(at ? { integrated_at: at } : {}),
      }]
      : [];
  const revision =
    text(payload.attribution_revision) ?? text(value.attribution_revision);
  const agent = text(payload.agent_definition) ?? text(value.agent_definition);
  const workType = text(payload.work_type) ?? text(value.work_type);
  const supersedes =
    Array.isArray(payload.supersedes)
      ? payload.supersedes.filter((item): item is string => typeof item === "string")
      : undefined;
  const attribution: DurabilityAttribution[] =
    revision && (kind === "work.attributed" || kind === "attribution" || agent !== undefined)
      ? [{
        ...(integrationCommit ? { integration_commit: integrationCommit } : {}),
        work_id: workId ?? null,
        agent_definition: agent ?? null,
        work_type: workType ?? null,
        attribution_revision: revision,
        ...(supersedes ? { supersedes } : {}),
      }]
      : [];
  return { integrations, attribution };
}

export async function readDurabilityEvidence(
  cwd: string,
): Promise<DurabilityEvidence> {
  const ref = (
    await git(["rev-parse", "--verify", "--quiet", "refs/tenet/records"], {
      cwd,
      env: GIT_ENV,
    }).catch(() => "")
  ).trim();
  if (!ref) return { integrations: [], attribution: [] };
  const names = (
    await git(["ls-tree", "-r", "--name-only", ref], { cwd, env: GIT_ENV })
  )
    .split(/\r?\n/)
    .filter(Boolean)
    .filter(
      (name) =>
        name.endsWith(".json") &&
        (name.startsWith("works/") ||
          name.startsWith("attribution/") ||
          name.startsWith("integrations/")),
    );
  const files = await catFileBatch(ref, names, { cwd, env: GIT_ENV });
  const integrations: DurabilityReceipt[] = [];
  const attribution: DurabilityAttribution[] = [];
  for (const [filename, bytes] of files) {
    let value: unknown;
    try {
      value = JSON.parse(bytes.toString("utf8"));
    } catch (error) {
      const head = await pinCommit(ref, { cwd, env: GIT_ENV });
      throw new Error(
        `invalid durability evidence at ${filename} (${head}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    const evidence = evidenceFromRecord(value);
    integrations.push(...evidence.integrations);
    attribution.push(...evidence.attribution);
  }
  return { integrations, attribution };
}

export async function loadDurabilityState(
  cwd: string,
  asOf: string,
): Promise<DurabilityState> {
  const filename = path.join(cwd, ".tenet", "durability-state.json");
  try {
    const value: unknown = JSON.parse(await readFile(filename, "utf8"));
    if (!validDurabilityState(value)) {
      throw new Error(`invalid durability state at ${filename}`);
    }
    return value as DurabilityState;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return emptyDurabilityState(asOf);
    throw error;
  }
}

export async function writeDurabilityState(
  cwd: string,
  state: DurabilityState,
): Promise<void> {
  await mkdir(path.join(cwd, ".tenet"), { recursive: true });
  const filename = path.join(cwd, ".tenet", "durability-state.json");
  await writeFile(filename, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

export async function resolveDurabilityHead(cwd: string): Promise<string> {
  const remote = (
    await git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], {
      cwd,
      env: GIT_ENV,
    }).catch(() => "")
  ).trim();
  const revision = remote || (
    await git(["rev-parse", "--verify", "--quiet", "refs/heads/main"], {
      cwd,
      env: GIT_ENV,
    }).catch(() => "")
  ).trim();
  return pinCommit(revision || "HEAD", { cwd, env: GIT_ENV });
}
