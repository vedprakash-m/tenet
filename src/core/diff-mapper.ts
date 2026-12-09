import { git, pinCommit, readBlobsById, type GitOptions } from "./git.js";

export type Hunk = {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  added: string[];
};

export type FileChange = {
  status: string;
  before?: string;
  after?: string;
  is_binary: boolean;
  hunks: Hunk[];
};

type RawChange = { change: FileChange; blobs: string[] };

export class DiffUnavailable extends Error {
  readonly code = "TN-GATE-UNKNOWN";
  constructor(readonly reason: string) {
    super(reason);
    this.name = "DiffUnavailable";
  }
}

function rawChanges(raw: string): RawChange[] {
  const fields = raw.split("\0");
  const changes: RawChange[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const header = fields[index];
    if (!header) break;
    const match = /^:([0-7]{6}) ([0-7]{6}) ([a-f0-9]+) ([a-f0-9]+) ([A-Z][0-9]*)$/.exec(header);
    const path = fields[++index];
    if (!match || !path) throw new DiffUnavailable("invalid-git-diff");
    const [, oldMode, newMode, oldId, newId, status = ""] = match;
    const kind = status[0];
    const after = kind === "R" || kind === "C" ? fields[++index] : path;
    if (!after) throw new DiffUnavailable("invalid-git-diff");
    changes.push({
      change: {
        status,
        ...(kind === "A" ? {} : { before: path }),
        ...(kind === "D" ? {} : { after }),
        is_binary: false,
        hunks: [],
      },
      blobs: [
        ...(oldId && oldMode !== "160000" && !/^0+$/.test(oldId) ? [oldId] : []),
        ...(newId && newMode !== "160000" && !/^0+$/.test(newId) ? [newId] : []),
      ],
    });
  }
  return changes;
}

function attachHunks(patch: string, changes: RawChange[]): void {
  let fileIndex = -1;
  let deletedTypeChange = false;
  let hunk: Hunk | undefined;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      if (!deletedTypeChange) fileIndex += 1;
      deletedTypeChange = false;
      hunk = undefined;
      continue;
    }
    const change = changes[fileIndex]?.change;
    if (change?.status === "T" && line.startsWith("deleted file mode ")) deletedTypeChange = true;
    if (!change || change.is_binary) continue;
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (match) {
      hunk = {
        oldStart: Number(match[1]), oldCount: Number(match[2] ?? 1),
        newStart: Number(match[3]), newCount: Number(match[4] ?? 1), added: [],
      };
      change.hunks.push(hunk);
    } else if (hunk && line.startsWith("+")) {
      hunk.added.push(line.slice(1).replace(/\r$/, ""));
    }
  }
  if (fileIndex + 1 !== changes.length) throw new DiffUnavailable("invalid-git-diff");
}

export async function mapDiff(base: string, tested: string, cwd = process.cwd()): Promise<{
  diffBase: string;
  changes: FileChange[];
}> {
  const env: NodeJS.ProcessEnv = {
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "0",
    GIT_CONFIG_PARAMETERS: undefined,
    LC_ALL: "C",
  };
  let renameLimit = false;
  const options: GitOptions = {
    cwd, env,
    onStderr: (message) => { renameLimit = /rename detection was skipped/.test(message); },
  };
  const [pinnedBase, head] = await Promise.all([pinCommit(base, { cwd, env }), pinCommit(tested, { cwd, env })]);
  const diffBase = (await git(["merge-base", pinnedBase, head], { cwd, env })).trim();
  const output = await git([
    "-c", "core.attributesfile=", "-c", "diff.algorithm=myers", "-c", "diff.renames=true",
    "-c", "diff.renameLimit=1000", "-c", "diff.mnemonicPrefix=false", "-c", "diff.noprefix=false",
    "-c", "diff.relative=false", "-c", "diff.suppressBlankEmpty=false", "-c", "diff.indentHeuristic=true",
    "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--text", "-M50%",
    "--raw", "-z", "--patch", "--unified=0", "--no-abbrev", "--submodule=short", diffBase, head, "--",
  ], options);
  if (renameLimit) throw new DiffUnavailable("rename-limit-exceeded");
  if (!output) return { diffBase, changes: [] };
  const separator = output.indexOf("\0\0");
  if (separator < 0) throw new DiffUnavailable("invalid-git-diff");
  const changes = rawChanges(output.slice(0, separator));
  const blobs = await readBlobsById(changes.flatMap(({ blobs }) => blobs), { cwd, env });
  for (const entry of changes) {
    entry.change.is_binary = entry.blobs.some((oid) => blobs.get(oid)?.includes(0));
  }
  attachHunks(output.slice(separator + 2), changes);
  return { diffBase, changes: changes.map(({ change }) => change) };
}
