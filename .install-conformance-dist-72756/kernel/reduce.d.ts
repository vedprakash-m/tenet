import type { Event, Finding } from "../types/generated.js";
type WireData = Record<string, unknown>;
export declare function orderedEvents(input: readonly Event[], work: string): Event[];
export type ReplayPack = {
    replay?: {
        pending_hours?: number;
    };
    pending_hours?: number;
};
export type TentativeMove = {
    event_id: string;
    station: string;
    time: string;
    deadline: string;
    status: "tentative" | "unjustified";
};
export type ReducedWork = {
    state: WireData | null;
    justified_station: string | null;
    tentative_moves: TentativeMove[];
    conflicts: string[][];
    findings: Finding[];
    applied: string[];
    held: string[];
};
export type ReplayContext = {
    work?: string;
    eligibleResolveIds?: ReadonlySet<string> | readonly string[];
};
export declare function reduce(input: readonly Event[], pack: ReplayPack, asOf: string, context?: ReplayContext): ReducedWork;
export declare function replayWorkGraph(input: readonly Event[], work: string, pack: ReplayPack, asOf: string, eligibleResolveIds?: ReadonlySet<string>): ReducedWork;
export {};
