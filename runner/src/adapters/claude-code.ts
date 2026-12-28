import { createHash } from "node:crypto";
import { lstat, readFile, readlink } from "node:fs/promises";
import path from "node:path";
import { indexSnapshot } from "../git-snapshot.js";
import { isMissingPath } from "../io.js";
import { executableExists, git, runTool } from "../tools.js";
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
			const before = await claudeWorktreeSnapshot(input.workdir);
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
			return await startManaged(executable, args, input, async (stdout, code) => {
				const parsed = parseClaudeOutput(
					stdout,
					code,
					await claudeChangedOutputs(input.workdir, before),
				);
				return { ...parsed, output: { ...parsed.output, outputs_collected: true } };
			});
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

export function parseClaudeOutput(
	stdout: string,
	exitCode: number,
	files: string[],
) {
	const parsed: unknown = JSON.parse(stdout.trim());
	if (!isRecord(parsed))
		throw new Error("Claude Code output must be an object");
	if (parsed.evidence !== undefined && !Array.isArray(parsed.evidence))
		throw new Error("Claude Code output.evidence must be an array");
	const cost: Cost =
		typeof parsed.total_cost_usd === "number"
			? { amount: parsed.total_cost_usd, unit: "USD", status: "known" }
			: { amount: null, unit: null, status: "unknown" };
	const usage = isRecord(parsed.usage) ? parsed.usage : null;
	return {
		output: {
			outputs: files,
			summary: parsed.result ?? parsed,
			...(Array.isArray(parsed.proposed_events) ? { proposed_events: parsed.proposed_events } : {}),
			...(Array.isArray(parsed.evidence) ? { evidence: parsed.evidence } : {}),
			...(parsed["x-judge"] !== undefined ? { "x-judge": parsed["x-judge"] } : {}),
		},
		status: {
			state: exitCode === 0 ? ("done" as const) : ("failed" as const),
			exit_code: exitCode,
			usage: {
				...(usage && typeof usage.input_tokens === "number"
					? { input_tokens: usage.input_tokens }
					: {}),
				...(usage && typeof usage.output_tokens === "number"
					? { output_tokens: usage.output_tokens }
					: {}),
				cost,
			},
		},
	};
}

type ClaudeWorktreeSnapshot = {
	head: string;
	files: Map<string, string>;
	index: Map<string, string>;
};

export async function claudeWorktreeSnapshot(
	cwd: string,
): Promise<ClaudeWorktreeSnapshot> {
	const head = (await git(cwd, ["rev-parse", "HEAD"])).stdout.trim();
	const listed = await git(cwd, [
		"ls-files",
		"-z",
		"--modified",
		"--deleted",
		"--others",
	]);
	const files = new Map<string, string>();
	for (const filename of listed.stdout.split("\0").filter(Boolean)) {
		if (
			filename.startsWith(".tenet/runner/requests/") ||
			filename.startsWith(".tenet/runner/results/")
		)
			continue;
		const absolute = path.resolve(cwd, filename);
		try {
			const metadata = await lstat(absolute);
			files.set(
				filename,
				metadata.isSymbolicLink()
					? `symlink:${await readlink(absolute)}`
					: `file:${createHash("sha256")
							.update(await readFile(absolute))
							.digest("hex")}`,
			);
		} catch (error) {
			if (!isMissingPath(error)) throw error;
			files.set(filename, "deleted");
		}
	}
	return { head, files, index: await indexSnapshot(cwd) };
}

export async function claudeChangedOutputs(
	cwd: string,
	before: ClaudeWorktreeSnapshot,
): Promise<string[]> {
	const after = await claudeWorktreeSnapshot(cwd);
	const changed = new Set(
		[
			...new Set([
				...before.files.keys(),
				...after.files.keys(),
				...before.index.keys(),
				...after.index.keys(),
			]),
		].filter(
			(filename) =>
				before.files.get(filename) !== after.files.get(filename) ||
				before.index.get(filename) !== after.index.get(filename),
		),
	);
	if (before.head !== after.head) {
		const committed = await git(cwd, [
			"diff",
			"--name-only",
			"--no-renames",
			"-z",
			before.head,
			after.head,
		]);
		for (const filename of committed.stdout.split("\0").filter(Boolean)) {
			changed.add(filename);
		}
	}
	const outputs: string[] = [];
	for (const filename of [...changed].sort()) {
		const digest = after.files.get(filename);
		const absolute = path.resolve(cwd, filename);
		try {
			const metadata = await lstat(absolute);
			if (!metadata.isFile()) continue;
			const fileDigest =
				digest?.startsWith("file:") === true
					? digest.slice("file:".length)
					: createHash("sha256")
							.update(await readFile(absolute))
							.digest("hex");
			outputs.push(`${filename}@sha256:${fileDigest}`);
		} catch (error) {
			if (!isMissingPath(error)) throw error;
		}
	}
	return outputs;
}

function extractVersion(value: string): string | null {
	return /(?:^|\D)(\d+\.\d+\.\d+)(?:\D|$)/.exec(value)?.[1] ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
