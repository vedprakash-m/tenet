export function policyError(code, text, options = {}) {
    const finding = {
        code,
        severity: options.severity ?? "error",
        rule: options.rule ?? null,
        file: options.file ?? null,
        line: null,
        ...text,
    };
    const error = new Error(text.message);
    error.code = code;
    error.finding = finding;
    return error;
}
export function finding(code, severity, text, options = {}) {
    return {
        code,
        severity,
        rule: options.rule ?? null,
        file: options.file ?? null,
        line: null,
        ...text,
    };
}
