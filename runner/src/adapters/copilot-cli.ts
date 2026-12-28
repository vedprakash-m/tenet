import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { isMissingPath } from "../io.js";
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
			const disabledMcps = await configuredMcpServers(
				executable,
				input.workdir,
			);
			return await startManaged(
				executable,
				[
					"-p",
					prompt(input),
					"--allow-tool",
					"read",
					"--allow-tool",
					"write",
					"--allow-tool",
					"shell",
					"--disable-builtin-mcps",
					...disabledMcps.flatMap((name) => ["--disable-mcp-server", name]),
					"--output-format",
					"json",
					"--no-ask-user",
					"--trust-folder",
					"-s",
				],
				input,
				(stdout, exitCode) =>
					parseCopilotOutput(stdout, exitCode, input.workdir),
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

export function parseCopilotOutput(
	stdout: string,
	exitCode: number,
	workdir: string,
) {
	const events = stdout
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => JSON.parse(line) as unknown);
	const result = [...events]
		.reverse()
		.find((event) => isRecord(event) && event.type === "result");
	const finalMessage = [...events]
		.reverse()
		.find(
			(event) =>
				isRecord(event) &&
				event.type === "assistant.message" &&
				isRecord(event.data) &&
				event.data.phase === "final_answer",
		);
	if (!isRecord(result))
		throw new Error("Copilot CLI output has no result event");
	const usage = isRecord(result.usage) ? result.usage : {};
	const changes = isRecord(usage.codeChanges) ? usage.codeChanges : {};
	const cost: Cost =
		typeof usage.premiumRequests === "number"
			? {
					amount: usage.premiumRequests,
					unit: "premium-request",
					status: "known",
				}
			: { amount: null, unit: null, status: "unknown" };
	const files = Array.isArray(changes.filesModified)
		? changes.filesModified.filter(
				(item): item is string => typeof item === "string",
			)
		: [];
	const outputs = files.flatMap((filename) => {
		const absolute = path.resolve(workdir, filename);
		const relative = path.relative(path.resolve(workdir), absolute);
		if (
			relative === "" ||
			relative === ".." ||
			relative.startsWith(`..${path.sep}`) ||
			path.isAbsolute(relative)
		) {
			throw new Error(
				`Copilot CLI changed a path outside its worktree: ${filename}`,
			);
		}
		const portable = relative.split(path.sep).join("/");
		let metadata: ReturnType<typeof lstatSync>;
		try {
			metadata = lstatSync(absolute);
		} catch (error) {
			if (!isMissingPath(error)) throw error;
			return [];
		}
		if (!metadata.isFile()) {
			throw new Error(`Copilot CLI changed a non-regular path: ${filename}`);
		}
		const digest = createHash("sha256")
			.update(readFileSync(absolute))
			.digest("hex");
		return [`${portable}@sha256:${digest}`];
	});
	const finalData =
		isRecord(finalMessage) && isRecord(finalMessage.data)
			? finalMessage.data
			: null;
	if (finalData && finalData.evidence !== undefined && !Array.isArray(finalData.evidence))
		throw new Error("Copilot CLI output.evidence must be an array");
	const message =
		finalData && typeof finalData.content === "string" ? finalData.content : "";
	let summary: unknown = message;
	try {
		summary = JSON.parse(message);
	} catch {
		// Keep the host's final human-readable message as the summary.
	}
	const reported =
		typeof result.exitCode === "number" ? result.exitCode : exitCode;
	return {
		output: {
			outputs,
			outputs_collected: true,
			summary,
			...(finalData && Array.isArray(finalData.proposed_events) ? { proposed_events: finalData.proposed_events } : {}),
			...(finalData && Array.isArray(finalData.evidence) ? { evidence: finalData.evidence } : {}),
			...(finalData && finalData["x-judge"] !== undefined ? { "x-judge": finalData["x-judge"] } : {}),
		},
		status: {
			state: reported === 0 ? ("done" as const) : ("failed" as const),
			exit_code: reported,
			usage: { cost },
		},
	};
}

async function configuredMcpServers(
	executable: string,
	cwd: string,
): Promise<string[]> {
	const result = await runTool({
		command: executable,
		args: ["mcp", "list", "--json"],
		cwd,
		allowFailure: true,
	});
	if (result.code !== 0) return [];
	const raw: unknown = JSON.parse(result.stdout);
	if (
		typeof raw !== "object" ||
		raw === null ||
		!("mcpServers" in raw) ||
		typeof raw.mcpServers !== "object" ||
		raw.mcpServers === null
	) {
		return [];
	}
	return Object.keys(raw.mcpServers);
}

function extractVersion(value: string): string | null {
	return /(?:^|\D)(\d+\.\d+\.\d+)(?:\D|$)/.exec(value)?.[1] ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
