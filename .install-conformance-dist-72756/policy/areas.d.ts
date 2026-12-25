import type { Policy } from "./types.js";
/** R-144: paths mapped to owners, decision rights and a work-in-progress limit. */
export type Area = {
    name: string;
    source: "tenet.yaml" | "codeowners";
    paths: string[];
    owners: string[];
    decision_rights: string[];
    wip: number | null;
};
export type AreaPaths = {
    areas: {
        area: Area;
        paths: string[];
    }[];
    unmatched: string[];
};
/** Declared areas in file order; else one per CODEOWNERS pattern; else none. */
export declare function listAreas(policy: Policy): Area[];
export declare function areaOfPath(policy: Policy, path: string): Area | null;
export declare function areasOfPaths(policy: Policy, paths: readonly string[]): AreaPaths;
