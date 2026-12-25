import { rename } from "node:fs/promises";
export declare function confine(value: string, root?: string): Promise<string>;
export declare function writeAtomic(filename: string, value: string | NodeJS.ArrayBufferView, options?: {
    mode?: number;
    renameFile?: typeof rename;
    retryDelay?: (milliseconds: number) => Promise<void>;
}): Promise<void>;
