import type { Event, Finding } from "../types/generated.js";
type EventReadContext = {
    cwd?: string;
    records_dir?: string;
    store?: "project" | "records";
};
export declare function eventFinding(file: string | null, schema: string, pointer: string): Finding;
export declare function readEvents(revision: string, work: string, context?: EventReadContext): Promise<{
    revision: string;
    events: Event[];
    findings: Finding[];
}>;
export {};
