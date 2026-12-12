import { executableExists, runTool } from "../tools.js";
import type {
	Adapter,
	AdapterLaunch,
	AdapterOutput,
	AdapterStart,
	AdapterStatus,
	Cost,
} from "../types.js";
import {
	cancelManaged,
	managedResult,
	managedStatus,
	startManaged,
} from "./managed.js";

export function claudeCodeAdapter(executable = "claude"): Adapter {
	return {
		name: "claude-code",
		capabilities() {
			return {
				headless: "enforced",
				structured_output: "enforced",
				usage: "declared",
				cost: "declared",
				path_restriction: "declared",
				network_restriction: "none",
				tool_isolation: "declared",
				cancel: "declared",
			};
		},
		async installed() {
			return await executableExists(executable, process.cwd());
		},
		async version() {
			const result = await runTool({
				command: executable,
				args: ["--version"],
				cwd: process.cwd(),
				allowFailure: true,
			});
			return extractVersion(result.stdout + result.stderr);
		},
		async start(input: AdapterLaunch): Promise<AdapterStart> {
			const args = [
				"-p",
				prompt(input),
				"--output-format",
				"json",
				"--permission-mode",
				"acceptEdits",
				"--allowedTools",
				"Read,Edit,Write,Bash,Git",
			];
			if (input.max_budget_usd !== undefined) {
				args.push("--max-budget-usd", String(input.max_budget_usd));
			}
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

export async function claudeVersionOutput(
	executable: string,
	cwd: string,
): Promise<{ version: string | null; digest_source: string }> {
	const result = await runTool({
		command: executable,
		args: ["--version"],
		cwd,
		allowFailure: true,
	});
	const digest_source = `${result.stdout}\n${result.stderr}`.trim();
	return { version: extractVersion(digest_source), digest_source };
}

function prompt(input: AdapterLaunch): string {
	return [
		`Read the agent card at ${input.card}.`,
		`Read the skill at ${input.skill}.`,
		`Read the assignment at ${input.assignment_path}.`,
		"Complete only the assigned work and return structured JSON with outputs and summary.",
	].join("\n");
}

function parseOutput(stdout: string, exitCode: number) {
	const parsed: unknown = JSON.parse(stdout.trim());
	if (!isRecord(parsed))
		throw new Error("Claude Code output must be an object");
	const files = Array.isArray(parsed.files_changed)
		? parsed.files_changed.filter(
				(item): item is string => typeof item === "string",
			)
		: [];
	const cost: Cost =
		typeof parsed.total_cost_usd === "number"
			? { amount: parsed.total_cost_usd, unit: "USD", status: "known" }
			: { amount: null, unit: null, status: "unknown" };
	return {
		output: {
			outputs: files,
			summary: parsed.result ?? parsed,
		},
		status: {
			state: exitCode === 0 ? ("done" as const) : ("failed" as const),
			exit_code: exitCode,
			usage: { cost },
		},
	};
}

function extractVersion(value: string): string | null {
	return /(?:^|\D)(\d+\.\d+\.\d+)(?:\D|$)/.exec(value)?.[1] ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
