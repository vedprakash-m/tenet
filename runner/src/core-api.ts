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
	recordRun(input: CoreStreams & { file: string }): Promise<MutationResult>;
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
		workNew: wrap("workNew", module),
		workNext: wrap("workNext", module),
		recordRun: wrap("recordRun", module),
		workAssign: wrap("workAssign", module),
		workResult: wrap("workResult", module),
		workLease: wrap("workLease", module),
		workRelease: wrap("workRelease", module),
		workEscalate: wrap("workEscalate", module),
	};
}

function wrap<K extends keyof CoreApi>(name: K, module: unknown): CoreApi[K] {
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
	return (async (input: Parameters<CoreApi[K]>[0]) => {
		try {
			return normalize(name, await Reflect.apply(target, module, [input]));
		} catch (error) {
			if (isFinding(error)) {
				throw new CoreApiError(error.code, error.message, null);
			}
			throw error;
		}
	}) as CoreApi[K];
}

function normalize<K extends keyof CoreApi>(
	name: K,
	value: unknown,
): Awaited<ReturnType<CoreApi[K]>> {
	if (!isRecord(value)) {
		throw new CoreApiError(
			"TN-INTERNAL",
			`${name} returned a non-object result.`,
			1,
		);
	}
	return value as Awaited<ReturnType<CoreApi[K]>>;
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
