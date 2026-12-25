import type { InitOptions, InitResult } from "./types.js";
import type { ReleaseIntegrity } from "./integrity.js";
export declare function init(options?: InitOptions, preparedIntegrity?: ReleaseIntegrity): Promise<InitResult>;
