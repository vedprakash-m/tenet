import type { HostContext, HostDescriptor, SelectableHost } from "./types.js";
export declare const hostDescriptors: HostDescriptor[];
export declare const HOST_DESCRIPTORS: HostDescriptor[];
export declare function detectHosts(context: HostContext, requested?: SelectableHost[]): Promise<HostDescriptor[]>;
export declare function compareUtf16(left: string, right: string): number;
