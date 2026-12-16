export type RunnerErrorOptions = {
	file?: string;
	fix?: string;
	exitCode: number;
};

export class RunnerError extends Error {
	readonly code: string;
	readonly exitCode: number;
	readonly file: string | null;
	readonly fix: string;

	constructor(code: string, message: string, options: RunnerErrorOptions) {
		super(message);
		this.name = "RunnerError";
		this.code = code;
		this.exitCode = options.exitCode;
		this.file = options.file ?? null;
		this.fix = options.fix ?? "Correct the runner state and retry.";
	}
}

export type RunnerFinding = {
	code: string;
	severity: "error";
	rule: null;
	file: string | null;
	line: null;
	message: string;
	fix: string;
};

export function findingFor(error: RunnerError): RunnerFinding {
	return {
		code: error.code,
		severity: "error",
		rule: null,
		file: error.file,
		line: null,
		message: error.message,
		fix: error.fix,
	};
}

export function commandErrorDetail(error: unknown): string {
	if (typeof error !== "object" || error === null || !("result" in error)) {
		return error instanceof Error ? error.message : String(error);
	}
	const result = error.result;
	if (typeof result !== "object" || result === null) {
		return error instanceof Error ? error.message : String(error);
	}
	const stderr =
		"stderr" in result && typeof result.stderr === "string"
			? result.stderr.trim()
			: "";
	const stdout =
		"stdout" in result && typeof result.stdout === "string"
			? result.stdout.trim()
			: "";
	return stderr || stdout || (error instanceof Error ? error.message : String(error));
}

export class UncertainHostStopError extends Error {
	readonly cause: unknown;

	constructor(cause: unknown, cleanupError: unknown) {
		super("Adapter launch failed and process cleanup could not be confirmed.", {
			cause,
		});
		this.name = "UncertainHostStopError";
		this.cause =
			cleanupError instanceof Error
				? new AggregateError([cause, cleanupError])
				: cause;
	}
}

export class HostLaunchStoppedError extends Error {
	readonly original: unknown;

	constructor(original: unknown) {
		super(
			original instanceof Error
				? original.message
				: `Adapter launch failed: ${String(original)}`,
		);
		this.name = "HostLaunchStoppedError";
		this.original = original;
	}
}

export function configError(file: string, problem: string): RunnerError {
	return new RunnerError("TN-RUNNER-CONFIG", `${file}: ${problem}.`, {
		file,
		exitCode: 2,
		fix: "Fix the file as runner/schema/runner.json describes and retry.",
	});
}

export function asRunnerError(error: unknown): RunnerError {
	if (error instanceof RunnerError) return error;
	if (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		typeof error.code === "string" &&
		"message" in error &&
		typeof error.message === "string"
	) {
		const exitCode =
			"exitCode" in error && typeof error.exitCode === "number"
				? error.exitCode
				: 1;
		return new RunnerError(error.code, error.message, { exitCode });
	}
	return new RunnerError(
		"TN-INTERNAL",
		error instanceof Error ? error.message : String(error),
		{ exitCode: 1 },
	);
}
