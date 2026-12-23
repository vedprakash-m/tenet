import { createRequire } from "node:module";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { readYaml } from "@vedprakash-m/tenet";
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
	workMove?(input: CoreStreams & { work: string; target: string }): Promise<MutationResult>;
	workInspect?(input: CoreStreams & { work: string }): Promise<{ events?: Array<{ type: string; time?: string; data?: Record<string, unknown> }> }>;
	workCriteriaBinding?(input: CoreStreams & { work: string }): Promise<{ definition_digest: string; criteria_digest: string }>;
	definitionAnswer?(input: CoreStreams & { work: string; branch?: string | null; events: Array<{ type: string; time?: string; data?: Record<string, unknown> }> }): Promise<{ verdict: "approve" | "stop" | "revise" | "unproven" | null }>;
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
		input: CoreStreams & { work: string; reason: string; trigger?: string },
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
			corePathMatches(allowedPaths, filename),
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
		workMove: async (input) =>
			(await call("workMove", module, [input.work, input.target, undefined, streams(input)], true)) as MutationResult,
		workInspect: async (input) =>
			(await call("workInspect", module, [input.work, streams(input)])) as { events?: Array<{ type: string; time?: string; data?: Record<string, unknown> }> },
		workCriteriaBinding: async (input) =>
			(await call("workCriteriaBinding", module, [input.work, streams(input)])) as { definition_digest: string; criteria_digest: string },
		definitionAnswer: async (input) => {
			const directory = await packetDirectory(input.cwd, input.work, input.branch);
			const packet = await readYaml(path.join(directory, "packet.yaml"));
			if (!isRecord(packet) || typeof packet.id !== "string" || packet.id.toLowerCase() !== input.work.toLowerCase()) {
				throw new CoreApiError("TN-WORK-STALE", `The packet at ${directory} does not belong to ${input.work}.`, 4);
			}
			return (await call("definitionAnswer", module, [{ cwd: input.cwd, directory, packet }, input.events])) as { verdict: "approve" | "stop" | "revise" | "unproven" | null };
		},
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
				[input.work, input.reason, input.trigger, streams(input)],
				true,
			)) as MutationResult & { report: string },
	};
}

type PathMatcher = (
	pattern: string,
	options: { dot: boolean; nocase: boolean },
) => (filename: string) => boolean;

let loadedPathMatcher: PathMatcher | undefined;

function corePathMatches(allowedPaths: string[], filename: string): boolean {
	loadedPathMatcher ??= loadCorePathMatcher();
	const normalize = (value: string) =>
		value.replaceAll("\\", "/").replace(/^\.\/+/, "").replace(/^\/+/, "");
	const includes = allowedPaths.filter((pattern) => !pattern.startsWith("!"));
	const excludes = allowedPaths
		.filter((pattern) => pattern.startsWith("!"))
		.map((pattern) => pattern.slice(1));
	const matches = (pattern: string) => {
		const normalized = normalize(pattern);
		return loadedPathMatcher?.(
			normalized.endsWith("/") ? `${normalized}**` : normalized,
			{
				dot: true,
				nocase: false,
			},
		)(normalize(filename)) === true;
	};
	return includes.some(matches) && !excludes.some(matches);
}

function loadCorePathMatcher(): PathMatcher {
	try {
		const coreRequire = createRequire(
			import.meta.resolve("@vedprakash-m/tenet"),
		);
		const loaded: unknown = coreRequire("picomatch");
		if (typeof loaded === "function") return loaded as PathMatcher;
		const defaultExport: unknown =
			typeof loaded === "object" && loaded !== null
				? Reflect.get(loaded, "default")
				: undefined;
		if (typeof defaultExport === "function") return defaultExport as PathMatcher;
	} catch (error) {
		throw new CoreApiError(
			"TN-ENV-REGISTRY",
			`The installed Tenet SDK cannot load its path matcher: ${
				error instanceof Error ? error.message : String(error)
			}`,
			3,
		);
	}
	throw new CoreApiError(
		"TN-ENV-REGISTRY",
		"The installed Tenet SDK returned an invalid path matcher.",
		3,
	);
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

async function packetDirectory(cwd: string, work: string, branch?: string | null): Promise<string> {
	const root = path.join(cwd, "tenet", "packets");
	const entries = await readdir(root, { withFileTypes: true });
	const candidates = entries.filter((entry) => entry.isDirectory() && entry.name.toLowerCase().startsWith(`${work.toLowerCase()}-`));
	const segment = branch?.replace(/^tenet\//i, "").toLowerCase();
	const selected = segment ? candidates.find((entry) => entry.name.toLowerCase() === segment) : candidates.length === 1 ? candidates[0] : undefined;
	if (!selected) throw new CoreApiError("TN-WORK-STALE", `The active packet for ${work} could not be selected.`, 4);
	return path.join(root, selected.name);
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
