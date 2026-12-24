import { catFileBatch } from "../core/git.js";
import { sha256 } from "../core/hash.js";

/**
 * The digest of the exact `tenet.yaml` of one commit of the target branch. A standing right (a grant, a campaign
 * approval) keeps it and counts only while the target's content is the same, however many commits land in between.
 * Unreadable is `undefined`, which equals nothing.
 */
export async function policyDigestAt(cwd: string, commit: string): Promise<string | undefined> {
  try {
    const blobs = await catFileBatch(commit, ["tenet.yaml"], { cwd, env: { GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" } });
    const bytes = blobs.get("tenet.yaml");
    return bytes ? `sha256:${sha256(bytes)}` : undefined;
  } catch { return undefined; }
}
