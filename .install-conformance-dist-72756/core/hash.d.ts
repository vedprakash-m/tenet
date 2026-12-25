import { type Clock } from "./clock.js";
export declare function sha256(value: string | NodeJS.ArrayBufferView): string;
export declare function sha256Text(value: NodeJS.ArrayBufferView): string;
export declare function jcs(value: unknown): string;
export declare function ulid(now: Clock | Date | number | string): string;
export declare function alias(value: string, occupied?: Iterable<string> | ((candidate: string) => boolean)): string;
