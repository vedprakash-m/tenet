export type GitOptions = {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    input?: string | Uint8Array;
    onStderr?: (message: string) => void;
};
/** For readers that must stay offline: Git may not fetch a missing object of a partial clone. */
export declare function gitEnvironment(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export declare function git(args: string[], options?: GitOptions): Promise<string>;
export type RawTreeEntry = {
    mode: string;
    type: string;
    oid: string;
    path: Buffer;
};
export declare function pinCommit(revision: string, options?: GitOptions): Promise<string>;
export declare function readRawTree(oid: string, options?: GitOptions): Promise<RawTreeEntry[]>;
export declare function readBlobsById(ids: Iterable<string>, options?: Omit<GitOptions, "input">): Promise<Map<string, Buffer>>;
export declare function catFileBatch(ref: string, paths: string[], options?: Omit<GitOptions, "input"> & {
    allowMissing?: boolean;
}): Promise<Map<string, Buffer>>;
export declare function lastChangedMap(paths: string[], options?: Omit<GitOptions, "input">): Promise<Map<string, string>>;
/** `owner/name` of this clone's forge repository, or null when its origin is not a forge address. */
export declare function forgeRepository(cwd: string): Promise<string | null>;
/**
 * The default branch's commit as this clone holds it, or undefined. It is never guessed from a branch name:
 * origin/HEAD says which branch it is, or else the policy's own `named` default branch does.
 */
export declare function authoritativeBranch(cwd: string, named?: string): Promise<string | undefined>;
export declare function writeRefFiles(ref: string, files: Record<string, string | Uint8Array>, message: string, options?: Omit<GitOptions, "input" | "env"> & {
    now?: Date;
    preservePromised?: boolean;
}): Promise<string>;
