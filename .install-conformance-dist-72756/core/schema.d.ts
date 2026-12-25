declare const schemaNames: readonly ["actor", "agent-card", "assignment", "board", "bundle", "claim", "criteria", "decision", "durability-state", "event", "evidence", "factory", "finding", "health-baseline", "health-input", "health-overlay", "interview", "intake-disposition", "inventory", "lock", "loop", "manifest", "manifest-local", "pack", "proof-card", "spec-front-matter", "step-assignment", "step-result", "subject", "tenet-yaml", "test-report", "work"];
export type SchemaName = (typeof schemaNames)[number];
export type SchemaError = {
    pointer: string;
    keyword: string;
    message: string;
};
export type ValidationResult = {
    ok: boolean;
    errors: SchemaError[];
};
export declare function safeFactoryText(value: unknown, _reference?: boolean): value is string;
export declare function validate(name: SchemaName, data: unknown, options?: {
    propertyPointers?: boolean;
}): ValidationResult;
export declare function generateTypes(): void;
export {};
