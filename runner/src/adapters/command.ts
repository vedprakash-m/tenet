import { executableExists } from "../tools.js";
import type {
	Adapter,
	AdapterLaunch,
	AdapterOutput,
	AdapterStart,
	AdapterStatus,
	CommandAdapterConfig,
	Cost,
} from "../types.js";
import {
	cancelManaged,
	managedResult,
	managedStatus,
	startManaged,
} from "./managed.js";

export function commandAdapter(config: CommandAdapterConfig): Adapter {
	const executable = config.argv[0] ?? "";
	return {
		name: "command",
		capabilities() {
			return {
				headless: "declared",
				structured_output: "declared",
				usage: "none",
				cost: "none",
				path_restriction: "none",
				network_restriction: "none",
				tool_isolation: "none",
				cancel: "declared",
			};
		},
		async installed() {
			return (
				executable.length > 0 &&
				(await executableExists(executable, process.cwd()))
			);
		},
		async version() {
			return null;
		},
		async start(input: AdapterLaunch): Promise<AdapterStart> {
			const args = config.argv
				.slice(1)
				.map((argument) => substitute(argument, input));
			return await startManaged(executable, args, input, parseOutput);
		},
		async status(runId: string): Promise<AdapterStatus> {
			return await managedStatus(runId);
		},
		async cancel(runId: string): Promise<boolean> {
			return await cancelManaged(runId, process.cwd());
		},
		async result(runId: string): Promise<AdapterOutput> {
			return await managedResult(runId);
		},
	};
}

function substitute(argument: string, input: AdapterLaunch): string {
	return argument
		.replaceAll("{card}", input.card)
		.replaceAll("{skill}", input.skill)
		.replaceAll("{assignment}", input.assignment_path);
}

function parseOutput(stdout: string, exitCode: number) {
	const raw = stdout.trim();
	if (!raw) throw new Error("Command adapter returned no structured output");
	const parsed: unknown = JSON.parse(raw);
	if (!isRecord(parsed))
		throw new Error("Command adapter output must be an object");
	const outputs = parsed.outputs;
	if (
		!Array.isArray(outputs) ||
		!outputs.every((item) => typeof item === "string")
	) {
		throw new Error("Command adapter output.outputs must be a string array");
	}
	if (parsed.proposed_events !== undefined && !Array.isArray(parsed.proposed_events)) {
		throw new Error("Command adapter output.proposed_events must be an array");
	}
	if (parsed.evidence !== undefined && !Array.isArray(parsed.evidence)) {
		throw new Error("Command adapter output.evidence must be an array");
	}
	const cost =
		parsed.cost === undefined
			? ({ amount: null, unit: null, status: "unknown" } satisfies Cost)
			: parseCost(parsed.cost);
	const usage = {
		cost,
		...(typeof parsed.input_tokens === "number"
			? { input_tokens: parsed.input_tokens }
			: {}),
		...(typeof parsed.output_tokens === "number"
			? { output_tokens: parsed.output_tokens }
			: {}),
	};
	return {
		output: { outputs, summary: parsed.summary ?? null,
			...(Array.isArray(parsed.proposed_events) ? { proposed_events: parsed.proposed_events } : {}),
			...(Array.isArray(parsed.evidence) ? { evidence: parsed.evidence } : {}),
			...(parsed["x-judge"] !== undefined ? { "x-judge": parsed["x-judge"] } : {}) },
		status: {
			state: exitCode === 0 ? ("done" as const) : ("failed" as const),
			exit_code: exitCode,
			usage,
		},
	};
}

function parseCost(value: unknown): Cost {
	if (!isRecord(value))
		throw new Error("Command adapter output.cost must be an object");
	if (
		value.status !== "known" &&
		value.status !== "estimated" &&
		value.status !== "unknown"
	) {
		throw new Error("Command adapter cost status is invalid");
	}
	return {
		amount: typeof value.amount === "number" ? value.amount : null,
		unit: typeof value.unit === "string" ? value.unit : null,
		status: value.status,
		...(typeof value.basis === "string" ? { basis: value.basis } : {}),
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
