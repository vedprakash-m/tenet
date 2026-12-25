import type { Policy, PolicyOptions } from "./types.js";
export type LoadedKit = {
    path: string;
    sha256: string;
};
export type LockVerification = LoadedKit & {
    ok: true;
    skipped: boolean;
    lock_sha256: string | null;
};
export declare function loadKit(policy: Policy): Promise<LoadedKit>;
export declare function verifyLock(options?: PolicyOptions): Promise<LockVerification>;
