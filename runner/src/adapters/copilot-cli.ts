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

export function copilotCliAdapter(executable = "copilot"): Adapter {
	return {
		name: "copilot-cli",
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
			return await startManaged(
				executable,
				[
					"-p",
					prompt(input),
					"--allow-tool",
					"Read",
					"--allow-tool",
					"Edit",
					"--allow-tool",
					"Bash",
					"--output-format",
					"json",
					"-s",
				],
				input,
				parseOutput,
			);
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

export async function copilotVersionOutput(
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
		"Complete only the assigned work and return a final result event with structured files and summary.",
	].join("\n");
}

function parseOutput(stdout: string, exitCode: number) {
	const events = stdout
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => JSON.parse(line) as unknown);
	const final = [...events]
		.reverse()
		.find((event) => isRecord(event) && event.type === "result");
	if (!isRecord(final))
		throw new Error("Copilot CLI output has no result event");
	const cost: Cost =
		typeof final.premiumRequests === "number"
			? {
					amount: final.premiumRequests,
					unit: "premium-request",
					status: "known",
				}
			: { amount: null, unit: null, status: "unknown" };
	const files = Array.isArray(final.files_changed)
		? final.files_changed.filter(
				(item): item is string => typeof item === "string",
			)
		: [];
	const reported =
		typeof final.exitCode === "number" ? final.exitCode : exitCode;
	return {
		output: {
			outputs: files,
			summary: final.result ?? final,
		},
		status: {
			state: reported === 0 ? ("done" as const) : ("failed" as const),
			exit_code: reported,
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
