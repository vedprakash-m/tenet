import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import path from "node:path";
import { commandErrorDetail, RunnerError } from "./errors.js";

export type ToolRun = {
	command: string;
	args: string[];
	cwd: string;
	env?: NodeJS.ProcessEnv;
	timeoutMs?: number;
	allowFailure?: boolean;
	/** Told the child's process number at once; the returned function is called when the child is gone. */
	onSpawn?: (pid: number) => () => void;
};

export type ToolResult = {
	code: number;
	stdout: string;
	stderr: string;
};

export async function runTool(input: ToolRun): Promise<ToolResult> {
	const spec =
		process.platform === "win32"
			? await windowsDirectCommandSpec(input.command, input.args, input.cwd)
			: {
					command: input.command,
					args: input.args,
					argumentLine: undefined as string | undefined,
					environment: {} as Record<string, string>,
				};
	const env = {
		...process.env,
		...input.env,
		...spec.environment,
		...(process.platform === "win32" ? { MSYS_NO_PATHCONV: "1" } : {}),
	};
	return await new Promise((resolve, reject) => {
		const child = spawn(
			spec.command,
			spec.argumentLine !== undefined ? [spec.argumentLine] : spec.args,
			{
				cwd: input.cwd,
				env,
				shell: false,
				windowsHide: true,
				windowsVerbatimArguments: spec.argumentLine !== undefined,
				// A tracked child leads its own group, so that what it starts can be found and stopped with it.
				detached: input.onSpawn !== undefined && process.platform !== "win32",
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		const gone = child.pid === undefined ? undefined : input.onSpawn?.(child.pid);
		const timer =
			input.timeoutMs === undefined
				? null
				: setTimeout(() => {
						timedOut = true;
						if (input.onSpawn === undefined || child.pid === undefined) child.kill("SIGKILL");
						else if (process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
						else spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true });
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
			gone?.();
			reject(error);
		});
		child.once("close", (code) => {
			if (timer) clearTimeout(timer);
			gone?.();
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
	limits: Pick<ToolRun, "timeoutMs" | "onSpawn"> = {},
): Promise<ToolResult> {
	return await runTool({ command: "git", args, cwd, allowFailure, ...limits });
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

function windowsPathSegments(command: string): string[] {
	if (path.isAbsolute(command) || /[\\/]/.test(command)) return [""];
	return (process.env.PATH ?? "").split(";").filter(Boolean);
}

async function firstExistingFile(
	candidates: string[],
): Promise<string | undefined> {
	for (const candidate of candidates) {
		try {
			const info = await stat(candidate);
			if (info.isFile()) return candidate;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
		}
	}
	return undefined;
}

export async function resolveWindowsExecutable(
	command: string,
	cwd: string,
): Promise<string> {
	const extensions = (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD;.PS1")
		.split(";")
		.filter(Boolean);
	if (!extensions.some((extension) => extension.toUpperCase() === ".PS1")) {
		extensions.push(".PS1");
	}
	const variants =
		path.extname(command) !== ""
			? [command]
			: [...extensions.map((extension) => `${command}${extension}`), command];
	for (const directory of windowsPathSegments(command)) {
		const candidates = variants.map((variant) =>
			directory === ""
				? path.resolve(cwd, variant)
				: path.join(directory, variant),
		);
		const found = await firstExistingFile(candidates);
		if (found) return found;
	}
	const error = new Error(`spawn ${command} ENOENT`) as NodeJS.ErrnoException;
	error.code = "ENOENT";
	throw error;
}

export function quoteWindowsBatchArgument(value: string): string {
	const escaped = value.replace(/(\\+)$/, "$1$1").replaceAll('"', '""');
	return `"${escaped}"`;
}

export async function windowsSpawnSpec(
	command: string,
	args: string[],
	cwd: string,
): Promise<{
	command: string;
	args: string[];
	argumentLine?: string;
	environment: Record<string, string>;
}> {
	const executable = await resolveWindowsExecutable(command, cwd);
	const extension = path.extname(executable).toLowerCase();
	const environment: Record<string, string> = {};
	if (extension === ".cmd" || extension === ".bat") {
		const prefix = `TENET_BATCH_${randomUUID().replaceAll("-", "")}`;
		const values = [executable, ...args].map(quoteWindowsBatchArgument);
		const variables = values.map((value, index) => {
			const name = `${prefix}_${index}`;
			environment[name] = value;
			return `%${name}%`;
		});
		return {
			command: process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe",
			args: [],
			argumentLine: `/d /s /c "${variables.join(" ")}"`,
			environment,
		};
	}
	if (extension === ".ps1") {
		return {
			command: "powershell.exe",
			args: [
				"-NoProfile",
				"-NonInteractive",
				"-ExecutionPolicy",
				"Bypass",
				"-File",
				executable,
				...args,
			],
			environment,
		};
	}
	return { command: executable, args, environment };
}

async function windowsDirectCommandSpec(
	command: string,
	args: string[],
	cwd: string,
): Promise<{
	command: string;
	args: string[];
	argumentLine?: string;
	environment: Record<string, string>;
}> {
	const base = path.basename(command).toLowerCase();
	if (
		base === "git" ||
		base === "git.exe" ||
		base === "where.exe" ||
		base === "powershell.exe" ||
		base === "taskkill" ||
		base === "taskkill.exe"
	) {
		return { command, args, environment: {} };
	}
	try {
		return await windowsSpawnSpec(command, args, cwd);
	} catch {
		return { command, args, environment: {} };
	}
}

export async function executableExists(
	command: string,
	cwd: string,
): Promise<boolean> {
	if (process.platform === "win32") {
		try {
			await resolveWindowsExecutable(command, cwd);
			return true;
		} catch {
			return false;
		}
	}
	if (path.isAbsolute(command) || /[\\/]/.test(command)) {
		try {
			const info = await stat(path.resolve(cwd, command));
			return info.isFile();
		} catch {
			return false;
		}
	}
	const result = await runTool({
		command: "which",
		args: [command],
		cwd,
		allowFailure: true,
	});
	return result.code === 0;
}
