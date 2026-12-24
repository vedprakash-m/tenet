import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { catFileBatch, git, writeRefFiles } from "../core/git.js";
import { jcs } from "../core/hash.js";
import type { SignedReceipt } from "../core/sign.js";
import { reportRecorderStorageError, type RecordsSnapshot, type RecordsStore } from "./records.js";

export { verifyVisualEvidence, type VisualArtifact } from "./visual-evidence.js";

export const evidenceRef = "refs/tenet/evidence";
export type Lines = Record<string, string>;

export function evidenceFilePath(storePath: string): string {
  if (!storePath.startsWith(`${evidenceRef}/`)) throw new Error("invalid evidence store path");
  const path = storePath.slice(evidenceRef.length + 1);
  if (!path || path.startsWith("/") || path.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("invalid evidence store path");
  }
  return path;
}

export function evidenceFiles(
  signed: SignedReceipt,
  snapshot: RecordsSnapshot,
): Lines {
  const path = evidenceFilePath(signed.envelope.store_path);
  const content = `${jcs(signed)}\n`;
  const previous = snapshot.files[path];
  if (previous !== undefined) {
    if (previous !== content) throw new Error("evidence path already holds different content");
    return {};
  }
  return { [path]: content };
}

export async function keepEvidence(
  store: RecordsStore,
  signed: SignedReceipt,
  wait: () => Promise<unknown> = () => delay(500 + Math.floor(Math.random() * 2501)),
): Promise<boolean> {
  const path = evidenceFilePath(signed.envelope.store_path);
  for (let retry = 0; retry <= 8; retry += 1) {
    const snapshot = await store.read([path]);
    const files = evidenceFiles(signed, snapshot);
    if (!Object.keys(files).length) return true;
    if (await store.write(snapshot, files, `tenet: evidence ${path}`)) return true;
    if (retry < 8) await wait();
  }
  return false;
}

export class GitEvidence implements RecordsStore {
  constructor(private readonly cwd: string) {}

  private async tip(): Promise<string | null> {
    const options = { cwd: this.cwd };
    const listing = await git(["ls-remote", "origin", evidenceRef], options);
    if (!listing.trim()) return null;
    const oid = listing.trim().split(/\s+/)[0] ?? "";
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid)) throw new Error("invalid evidence ref");
    await git(["fetch", "--no-tags", "--no-write-fetch-head", "origin", oid], options);
    return oid;
  }

  async read(paths: string[]): Promise<RecordsSnapshot> {
    const options = { cwd: this.cwd };
    const oid = await this.tip();
    if (!oid) return { tip: null, files: {} };
    const blobs = await catFileBatch(oid, paths, { ...options, allowMissing: true });
    return {
      tip: oid,
      files: Object.fromEntries([...blobs].map(([path, bytes]) => [path, bytes.toString("utf8")])),
    };
  }

  async readDirectory(path: string): Promise<RecordsSnapshot> {
    const directory = evidenceFilePath(`${evidenceRef}/${path}`);
    const oid = await this.tip();
    if (!oid) return { tip: null, files: {} };
    const options = { cwd: this.cwd };
    const names = await git(["ls-tree", "-r", "-z", "--full-tree", "--name-only", oid, "--", directory], options);
    const full = names.split("\0").filter((name) => name.startsWith(directory + "/"));
    const blobs = await catFileBatch(oid, full, options);
    return {
      tip: oid,
      files: Object.fromEntries([...blobs].map(([name, bytes]) => [name, bytes.toString("utf8")])),
    };
  }

  async write(snapshot: RecordsSnapshot, files: Lines, description: string): Promise<boolean> {
    const cwd = this.cwd;
    const options = { cwd };
    const staging = `refs/tenet/staging/${randomUUID()}`;
    try {
      let base = snapshot.tip;
      if (!base) {
        const empty = (await git(["mktree"], { cwd, input: "" })).trim();
        base = (await git(["commit-tree", empty, "-m", "tenet: evidence root"], {
          cwd,
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "tenet-recorder",
            GIT_AUTHOR_EMAIL: "tenet-recorder@localhost",
            GIT_COMMITTER_NAME: "tenet-recorder",
            GIT_COMMITTER_EMAIL: "tenet-recorder@localhost",
          },
        })).trim();
      }
      await git(["update-ref", staging, base], options);
      // The leased parent already holds the unchanged blobs on origin.
      const commit = await writeRefFiles(staging, files, description, { ...options, preservePromised: true });
      try {
        await git(["push", `--force-with-lease=${evidenceRef}:${snapshot.tip ?? ""}`, "origin", `${commit}:${evidenceRef}`], options);
        return true;
      } catch (error) {
        reportRecorderStorageError(evidenceRef, "push failed", error);
        return false;
      }
    } finally {
      await git(["update-ref", "-d", staging], options).catch(() => undefined);
    }
  }
}
