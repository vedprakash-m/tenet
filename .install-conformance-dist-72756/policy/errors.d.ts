import type { DiagnosticText } from "../core/messages.js";
import type { Finding } from "../types/generated.js";
import type { PolicyError } from "./types.js";
export declare function policyError(code: string, text: DiagnosticText, options?: {
    file?: string | null;
    rule?: string | null;
    severity?: Finding["severity"];
}): PolicyError;
export declare function finding(code: string, severity: Finding["severity"], text: DiagnosticText, options?: {
    file?: string;
    rule?: string;
}): Finding;
