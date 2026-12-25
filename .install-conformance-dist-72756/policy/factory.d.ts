import type { Factory } from "../types/generated.js";
export type FactoryDefinition = Factory;
export type FactoryRoute = {
    worker: string;
    role: string;
    agent_definition: string;
    model?: string;
    harness?: string;
};
export type FactorySelectors = {
    lane?: string;
    role?: string;
    complexity?: string;
};
export type LoadedFactory = {
    path: string;
    digest: string;
    definition: FactoryDefinition;
};
export declare function validateFactory(value: unknown): FactoryDefinition;
export declare function loadFactory(cwd: string): Promise<LoadedFactory | null>;
export declare function routeFactory(value: unknown, selectors?: FactorySelectors): FactoryRoute | null;
export declare function factorySelectors(value: unknown): FactorySelectors;
