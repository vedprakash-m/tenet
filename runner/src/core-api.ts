import path from "node:path";
import type {
	AssignResult,
	LeaseResult,
	MutationResult,
	RunRecord,
	WorkNewResult,
	WorkNextResult,
} from "./types.js";

export type CoreStreams = {
	cwd: string;
	stdin: NodeJS.ReadableStream;
	stdout: NodeJS.WritableStream;
	now: () => Date;
};

export type CoreApi = {
	pathMatches?(
		allowedPaths: string[],
		filename: string,
	): Promise<boolean>;
	workNew(
		input: CoreStreams & {
			title: string;
			type: string;
			work_type: string;
			lane?: "quick" | "careful" | "deep";
			base?: string;
			parent?: string;
		},
	): Promise<WorkNewResult>;
	workNext(input: CoreStreams & { work: string }): Promise<WorkNextResult>;
	recordRun(
		input: CoreStreams & { work: string; file: string },
	): Promise<MutationResult>;
	workAssign(
		input: CoreStreams & { work: string; step?: string; attempt?: number },
	): Promise<AssignResult>;
	workResult(
		input: CoreStreams & { work: string; file: string },
	): Promise<MutationResult & { accepted: true }>;
	workLease(
		input: CoreStreams & { work: string; minutes: number; paths?: string[] },
	): Promise<LeaseResult>;
	workRelease(
		input: CoreStreams & { work: string; lease: string },
	): Promise<MutationResult>;
	workEscalate(
		input: CoreStreams & { work: string; reason: string },
	): Promise<MutationResult & { report: string }>;
};

export class CoreApiError extends Error {
	readonly code: string;
	readonly exitCode: number | null;

	constructor(code: string, message: string, exitCode: number | null = null) {
		super(message);
		this.name = "CoreApiError";
		this.code = code;
		this.exitCode = exitCode;
	}
}

export async function loadCoreApi(): Promise<CoreApi> {
	const module: unknown = await import("@vedprakash-m/tenet");
	return {
		pathMatches: async (allowedPaths, filename) =>
			await callBoolean(
				"pathMatches",
				module,
				[allowedPaths, filename],
			),
		workNew: async (input) =>
			(await call(
				"workNew",
				module,
				[
					{
						title: input.title,
						type: input.type,
						workType: input.work_type,
						...(input.lane !== undefined ? { lane: input.lane } : {}),
						...(input.base !== undefined ? { base: input.base } : {}),
						...(input.parent !== undefined ? { parent: input.parent } : {}),
					},
					streams(input),
				],
				true,
			)) as WorkNewResult,
		workNext: async (input) =>
			(await call("workNext", module, [input])) as WorkNextResult,
		recordRun: async (input) =>
			(await call(
				"recordRun",
				module,
				[{ ...streams(input), work: input.work, file: relative(input) }],
				true,
			)) as MutationResult,
		workAssign: async (input) =>
			(await call(
				"workAssign",
				module,
				[
					input.work,
					{
						...(input.step !== undefined ? { step: input.step } : {}),
						...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
					},
					streams(input),
				],
				true,
			)) as AssignResult,
		workResult: async (input) =>
			(await call(
				"workResult",
				module,
				[input.work, relative(input), streams(input)],
				true,
			)) as MutationResult & { accepted: true },
		workLease: async (input) =>
			(await call(
				"workLease",
				module,
				[
					input.work,
					{
						minutes: input.minutes,
						...(input.paths !== undefined ? { paths: input.paths } : {}),
					},
					streams(input),
				],
				true,
			)) as LeaseResult,
		workRelease: async (input) =>
			(await call(
				"workRelease",
				module,
				[input.work, input.lease, streams(input)],
				true,
			)) as MutationResult,
		workEscalate: async (input) =>
			(await call(
				"workEscalate",
				module,
				[input.work, input.reason, undefined, streams(input)],
				true,
			)) as MutationResult & { report: string },
	};
}

async function callBoolean(
	name: string,
	module: unknown,
	args: unknown[],
): Promise<boolean> {
	if (typeof module !== "object" || module === null) {
		throw new CoreApiError(
			"TN-ENV-REGISTRY",
			"The published Tenet SDK did not load.",
			3,
		);
	}
	const target: unknown = Reflect.get(module, name);
	if (typeof target !== "function") {
		throw new CoreApiError(
			"TN-ENV-REGISTRY",
			`The installed Tenet SDK has no ${name} export.`,
			3,
		);
	}
	try {
		const value: unknown = await Reflect.apply(target, module, args);
		if (typeof value !== "boolean") {
			throw new CoreApiError(
				"TN-INTERNAL",
				`${name} returned a non-boolean result.`,
				1,
			);
		}
		return value;
	} catch (error) {
		if (error instanceof CoreApiError) throw error;
		throw error;
	}
}

function streams(input: CoreStreams): CoreStreams {
	return {
		cwd: input.cwd,
		stdin: input.stdin,
		stdout: input.stdout,
		now: input.now,
	};
}

function relative(input: CoreStreams & { file: string }): string {
	return path.relative(input.cwd, input.file).replaceAll(path.sep, "/");
}

async function call(
	name: keyof CoreApi,
	module: unknown,
	args: unknown[],
	resultEnvelope = false,
): Promise<unknown> {
	if (typeof module !== "object" || module === null) {
		throw new CoreApiError(
			"TN-ENV-REGISTRY",
			"The published Tenet SDK did not load.",
			3,
		);
	}
	const target: unknown = Reflect.get(module, name);
	if (typeof target !== "function") {
		throw new CoreApiError(
			"TN-ENV-REGISTRY",
			`The installed Tenet SDK has no ${name} export.`,
			3,
		);
	}
	try {
		const value = normalize(name, await Reflect.apply(target, module, args));
		if (!resultEnvelope) return value;
		const result = value.result;
		if (!isRecord(result)) {
			throw new CoreApiError(
				"TN-INTERNAL",
				`${name} returned a non-object result.`,
				1,
			);
		}
		return result;
	} catch (error) {
		if (isFinding(error)) {
			throw new CoreApiError(error.code, error.message, null);
		}
		throw error;
	}
}

function normalize<K extends keyof CoreApi>(
	name: K,
	value: unknown,
): Record<string, unknown> {
	if (!isRecord(value)) {
		throw new CoreApiError(
			"TN-INTERNAL",
			`${name} returned a non-object result.`,
			1,
		);
	}
	return value;
}

function isFinding(error: unknown): error is { code: string; message: string } {
	return (
		isRecord(error) &&
		typeof error.code === "string" &&
		typeof error.message === "string"
	);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function runRecord(
	work: string,
	by: string,
	runId: string,
	seq: number,
	type: RunRecord["type"],
	data: Record<string, unknown>,
): RunRecord {
	return {
		schema_version: 1,
		type,
		work,
		by,
		run_id: runId,
		seq,
		data,
	};
}
