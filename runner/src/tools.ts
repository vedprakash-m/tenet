import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";
import { commandErrorDetail, RunnerError } from "./errors.js";

export type ToolRun = {
	command: string;
	args: string[];
	cwd: string;
	env?: NodeJS.ProcessEnv;
	timeoutMs?: number;
	allowFailure?: boolean;
};

export type ToolResult = {
	code: number;
	stdout: string;
	stderr: string;
};

export async function runTool(input: ToolRun): Promise<ToolResult> {
	const env = {
		...process.env,
		...input.env,
		...(process.platform === "win32" ? { MSYS_NO_PATHCONV: "1" } : {}),
	};
	return await new Promise((resolve, reject) => {
		const child = spawn(input.command, input.args, {
			cwd: input.cwd,
			env,
			shell: false,
			windowsHide: true,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		const timer =
			input.timeoutMs === undefined
				? null
				: setTimeout(() => {
						timedOut = true;
						child.kill("SIGKILL");
					}, input.timeoutMs);
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk: string) => {
			stderr += chunk;
		});
		child.once("error", (error) => {
			if (timer) clearTimeout(timer);
			reject(error);
		});
		child.once("close", (code) => {
			if (timer) clearTimeout(timer);
			const result = { code: code ?? 1, stdout, stderr };
			if (!timedOut && (code === 0 || input.allowFailure)) {
				resolve(result);
				return;
			}
			const detail = timedOut
				? `timed out after ${input.timeoutMs ?? 0} ms`
				: stderr.trim() || stdout.trim() || `exited with ${code ?? 1}`;
			const error = new Error(
				`${input.command} ${input.args.join(" ")} ${detail}`,
			);
			(error as Error & { result?: ToolResult }).result = result;
			reject(error);
		});
	});
}

export async function git(
	cwd: string,
	args: string[],
	allowFailure = false,
): Promise<ToolResult> {
	return await runTool({ command: "git", args, cwd, allowFailure });
}

export async function gh(
	cwd: string,
	args: string[],
	allowFailure = false,
): Promise<ToolResult> {
	try {
		return await runTool({
			command: "gh",
			args,
			cwd,
			allowFailure,
			env: { MSYS_NO_PATHCONV: "1" },
		});
	} catch (error) {
		const environmentError = githubCliEnvironmentError(error);
		if (!environmentError) throw error;
		throw environmentError;
	}
}

export function githubCliEnvironmentError(error: unknown): RunnerError | null {
	const detail = commandErrorDetail(error);
	const missing =
		(error as NodeJS.ErrnoException).code === "ENOENT" ||
		/\b(?:authentication|not logged|auth login|bad credentials|401|no git remotes? found)\b/i.test(
			detail,
		);
	if (!missing) return null;
	const noRemote = /no git remotes? found/i.test(detail);
	return new RunnerError(
		"TN-ENV-GIT-FAILED",
		noRemote
			? `GitHub CLI cannot find a repository remote: ${detail}`
			: `GitHub CLI is unavailable or unauthenticated: ${detail}`,
		{
			exitCode: 3,
			fix: noRemote
				? "Add the repository's origin remote, then retry."
				: "Install gh and run gh auth login, then retry.",
		},
	);
}

export async function executableExists(
	command: string,
	cwd: string,
): Promise<boolean> {
	if (path.isAbsolute(command) || command.includes(path.sep)) {
		try {
			await access(path.resolve(cwd, command));
			return true;
		} catch {
			return false;
		}
	}
	const result = await runTool({
		command: process.platform === "win32" ? "where.exe" : "which",
		args: [command],
		cwd,
		allowFailure: true,
	});
	return result.code === 0;
}
