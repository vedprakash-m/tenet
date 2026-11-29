import { createHash } from "node:crypto";
import { git, pinCommit, readRawTree, type RawTreeEntry } from "../core/git.js";
import { message } from "../core/messages.js";
import { fail } from "../core/output.js";
import type { Subject } from "../types/generated.js";

export type SubjectExclusions = { records_dir: string | Uint8Array; generated_views?: readonly (string | Uint8Array)[] };

function exclusionBytes(path: string | Uint8Array): Buffer {
  const raw = Buffer.from(path);
  let end = raw.length;
  while (end > 0 && raw[end - 1] === 47) end -= 1;
  return raw.subarray(0, end);
}

export function subjectForTree(tree: readonly RawTreeEntry[], exclusions: SubjectExclusions): Subject {
  const excluded = [exclusions.records_dir, ".tenet", "now.md", "now.html", ...(exclusions.generated_views ?? [])]
    .map(exclusionBytes).filter((path) => path.length > 0);
  const included = tree.filter((entry) => !excluded.some((prefix) =>
    entry.path.subarray(0, prefix.length).equals(prefix) &&
    (entry.path.length === prefix.length || entry.path[prefix.length] === 47)));
  included.sort((left, right) => Buffer.compare(left.path, right.path));
  const hash = createHash("sha256");
  for (const entry of included) {
    hash.update(entry.mode + " " + entry.type + " " + entry.oid + "\t", "ascii");
    hash.update(entry.path);
    hash.update("\0", "ascii");
  }
  return { kind: "git-tree", digest: "sha256:" + hash.digest("hex") };
}

export async function subject(
  revision: string | { kind: "working-tree" },
  exclusions: SubjectExclusions,
  context: { cwd?: string } = {},
): Promise<Subject> {
  if (typeof revision !== "string" && await git(["status", "--porcelain=v1", "-z", "--untracked-files=all"], context)) {
    const words = message("TN-SUBJ-DIRTY", { command: "verify" });
    throw fail("TN-SUBJ-DIRTY", words.message, words.fix);
  }
  const pinned = await pinCommit(typeof revision === "string" ? revision : "HEAD", context);
  return subjectForTree(await readRawTree(pinned, context), exclusions);
}
