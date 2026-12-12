import { readFile } from "node:fs/promises";
import os from "node:os";
import { runTool } from "./tools.js";
import type { ProcessIdentity } from "./types.js";

export type HolderState =
	| "live"
	| "absent"
	| "reused"
	| "inaccessible"
	| "ambiguous";

export async function captureProcessIdentity(
	pid: number,
	command: string,
	cwd: string,
): Promise<ProcessIdentity> {
	const bootPromise = readBootId(cwd);
	let started_at: string;
	try {
		started_at = await readStartedAt(pid, cwd);
	} catch (error) {
		if (
			(error as NodeJS.ErrnoException).code !== "ENOENT" &&
			!/Cannot find a process|No such process|no such process/i.test(
				String(error),
			)
		) {
			throw error;
		}
		started_at = `absent:${new Date().toISOString()}`;
	}
	const boot_id = await bootPromise;
	return {
		host: os.hostname(),
		boot_id,
		pid,
		started_at,
		...(process.platform === "win32" ? {} : { pgid: pid }),
		command,
	};
}

export async function probeProcessIdentity(
	expected: ProcessIdentity,
	cwd: string,
): Promise<HolderState> {
	if (expected.host !== os.hostname()) return "ambiguous";
	try {
		const boot_id = await readBootId(cwd);
		const started_at = await readStartedAt(expected.pid, cwd);
		if (boot_id !== expected.boot_id || started_at !== expected.started_at) {
			return "reused";
		}
		if (process.platform === "darwin") {
			const command = await runTool({
				command: "ps",
				args: ["-o", "comm=", "-p", String(expected.pid)],
				cwd,
				allowFailure: true,
			});
			if (command.code !== 0) return "absent";
			if (command.stdout.trim() !== expected.command) return "reused";
		}
		return "live";
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
		const result = (
			error as Error & {
				result?: { code: number; stderr: string };
			}
		).result;
		if (
			result?.code === 1 ||
			/no such process|not found/i.test(result?.stderr ?? "")
		) {
			return "absent";
		}
		if (/access.*denied|permission denied/i.test(String(error)))
			return "inaccessible";
		return "ambiguous";
	}
}

export async function stopProcessIdentity(
	identity: ProcessIdentity,
	cwd: string,
): Promise<boolean> {
	let state = await probeProcessIdentity(identity, cwd);
	if (state !== "live") return state === "absent" || state === "reused";
	if (process.platform === "win32") {
		await runTool({
			command: "taskkill",
			args: ["/T", "/PID", String(identity.pid)],
			cwd,
			allowFailure: true,
		});
	} else {
		try {
			process.kill(-(identity.pgid ?? identity.pid), "SIGTERM");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
			throw error;
		}
	}
	const first = await waitForGone(identity, cwd, 10_000);
	if (first) return true;
	state = await probeProcessIdentity(identity, cwd);
	if (state !== "live") return state === "absent" || state === "reused";
	if (process.platform === "win32") {
		await runTool({
			command: "taskkill",
			args: ["/T", "/F", "/PID", String(identity.pid)],
			cwd,
			allowFailure: true,
		});
	} else {
		try {
			process.kill(-(identity.pgid ?? identity.pid), "SIGKILL");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
			throw error;
		}
	}
	return await waitForGone(identity, cwd, 10_000);
}

async function waitForGone(
	identity: ProcessIdentity,
	cwd: string,
	timeoutMs: number,
): Promise<boolean> {
	const started = Date.now();
	while (Date.now() - started < timeoutMs) {
		if (
			process.platform === "win32" &&
			!(await windowsPidExists(identity.pid, cwd))
		) {
			return true;
		}
		const state = await probeProcessIdentity(identity, cwd);
		if (state === "absent" || state === "reused") return true;
		await new Promise((resolve) => setTimeout(resolve, 250));
	}

	async function windowsPidExists(pid: number, cwd: string): Promise<boolean> {
		const result = await runTool({
			command: "tasklist.exe",
			args: ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"],
			cwd,
			allowFailure: true,
		});
		return result.code === 0 && result.stdout.includes(`"${pid}"`);
	}
	return false;
}

async function readBootId(cwd: string): Promise<string> {
	if (process.platform === "linux") {
		return (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim();
	}
	if (process.platform === "darwin") {
		const result = await runTool({
			command: "sysctl",
			args: ["-n", "kern.boottime"],
			cwd,
		});
		return result.stdout.trim();
	}
	const result = await runTool({
		command: "powershell.exe",
		args: [
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			"(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o')",
		],
		cwd,
	});
	return result.stdout.trim();
}

async function readStartedAt(pid: number, cwd: string): Promise<string> {
	if (process.platform === "linux") {
		const stat = await readFile(`/proc/${pid}/stat`, "utf8");
		const end = stat.lastIndexOf(")");
		const fields = stat.slice(end + 2).split(/\s+/);
		const ticks = fields[19];
		if (!ticks) {
			const error = new Error(`cannot read start time for pid ${pid}`);
			(error as NodeJS.ErrnoException).code = "ENOENT";
			throw error;
		}
		return ticks;
	}
	if (process.platform === "darwin") {
		const result = await runTool({
			command: "ps",
			args: ["-o", "lstart=", "-p", String(pid)],
			cwd,
		});
		return result.stdout.trim();
	}
	const result = await runTool({
		command: "powershell.exe",
		args: [
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			`$p = Get-Process -Id ${pid}; $p.StartTime.ToUniversalTime().ToString('o')`,
		],
		cwd,
	});
	return result.stdout.trim();
}
