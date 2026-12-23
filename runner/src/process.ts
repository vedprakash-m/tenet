import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import readline from "node:readline";
import os from "node:os";
import { runTool } from "./tools.js";
import type { ProcessIdentity } from "./types.js";

export type HolderState =
	| "live"
	| "absent"
	| "reused"
	| "inaccessible"
	| "ambiguous";

type ProcessQueries = {
	platform?: NodeJS.Platform;
	boot?: (cwd: string) => Promise<string>;
	started?: (pid: number, cwd: string) => Promise<string>;
	command?: (pid: number, cwd: string, allowAbsent?: boolean) => Promise<string | null>;
	group?: (pgid: number, cwd: string) => Promise<number[]>;
	processes?: (cwd: string) => Promise<WindowsProcess[]>;
};

type WindowsProcess = { pid: number; parent: number; started: string | null };

type WindowsQuery = {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
};
let windowsShell: ReturnType<typeof spawn> | undefined;
let windowsRequests = new Map<number, WindowsQuery>();
let windowsQueue: number[] = [];
let windowsSequence = 0;
let windowsBoot: Promise<string> | undefined;

function windowsQuery(command: string): Promise<unknown> {
	const shell =
		windowsShell ??
		spawn(
			"powershell.exe",
			["-NoProfile", "-NonInteractive", "-Command", "-"],
			{ stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
		);
	if (!windowsShell) {
		windowsShell = shell;
		if (!shell.stdout)
			throw new Error("Windows process query stdout is unavailable");
		const output = readline.createInterface({ input: shell.stdout });
		output.on("line", (line) => {
			const match = /^TENET-PROCESS-RESULT:(\d+):(.*)$/.exec(line);
			if (!match) return;
			const id = Number(match[1]);
			const request = windowsRequests.get(id);
			if (!request) return;
			windowsRequests.delete(id);
			windowsQueue = windowsQueue.filter((queued) => queued !== id);
			const response = JSON.parse(match[2] ?? "{}") as {
				ok: boolean;
				value?: unknown;
				error?: string;
			};
			if (response.ok) request.resolve(response.value);
			else
				request.reject(
					new Error(response.error ?? "Windows process query failed"),
				);
			if (windowsRequests.size === 0) unrefWindowsShell(shell);
		});
		shell.stderr?.resume();
		shell.once("error", (error) => rejectWindowsRequests(error));
		shell.once("close", () =>
			rejectWindowsRequests(new Error("Windows process query shell closed")),
		);
	}
	shell.ref();
	for (const stream of [shell.stdin, shell.stdout, shell.stderr]) {
		if (stream && "ref" in stream && typeof stream.ref === "function")
			stream.ref();
	}
	const id = ++windowsSequence;
	const result = new Promise<unknown>((resolve, reject) => {
		windowsRequests.set(id, { resolve, reject });
		windowsQueue.push(id);
	});
	shell.stdin?.write(
		`try { $result = & { ${command} }; [Console]::Out.WriteLine('TENET-PROCESS-RESULT:${id}:' + (ConvertTo-Json -InputObject @{ok=$true; value=$result} -Compress -Depth 4)) } catch { [Console]::Out.WriteLine('TENET-PROCESS-RESULT:${id}:' + (ConvertTo-Json -InputObject @{ok=$false; error=$_.Exception.Message} -Compress -Depth 4)) }\n`,
	);
	return result;
}

function unrefWindowsShell(shell: ReturnType<typeof spawn>): void {
	shell.unref();
	for (const stream of [shell.stdin, shell.stdout, shell.stderr]) {
		if (stream && "unref" in stream && typeof stream.unref === "function")
			stream.unref();
	}
}

function rejectWindowsRequests(error: Error): void {
	for (const id of windowsQueue) windowsRequests.get(id)?.reject(error);
	windowsRequests = new Map();
	windowsQueue = [];
	windowsShell = undefined;
}

export async function captureProcessIdentity(
	pid: number,
	commandHint: string,
	cwd: string,
	ownsGroup = false,
	includeDescendants = true,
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
	const command =
		process.platform === "darwin" && !started_at.startsWith("absent:")
			? ((await readCommand(pid, cwd, true)) ?? commandHint)
			: commandHint;
	const identity: ProcessIdentity = {
		host: os.hostname(),
		boot_id,
		pid,
		started_at,
		...(process.platform !== "win32" && ownsGroup
			? { pgid: pid, owns_group: true }
			: {}),
		command,
	};
	identity.owned_processes = includeDescendants
		? await captureOwnedProcesses(identity, cwd)
		: [{ pid, started_at }];
	return identity;
}

export async function probeProcessIdentity(
	expected: ProcessIdentity,
	cwd: string,
	queries: ProcessQueries = {},
): Promise<HolderState> {
	if (expected.host !== os.hostname()) return "ambiguous";
	const platform = queries.platform ?? process.platform;
	try {
		const boot_id = await (queries.boot ?? readBootId)(cwd);
		const started_at = await (queries.started ?? readStartedAt)(expected.pid, cwd);
		if (boot_id !== expected.boot_id) {
			return "reused";
		}
		if (started_at !== expected.started_at) {
			const descendants = await missingLeaderState(expected, cwd, queries, started_at);
			return descendants === "absent" ? "reused" : descendants;
		}
		if (platform === "darwin") {
			const command = await (queries.command ?? readCommand)(expected.pid, cwd, true);
			if (command === null || command !== expected.command) {
				const descendants = await missingLeaderState(expected, cwd, queries);
				return descendants === "absent" ? "reused" : descendants;
			}
		}
		return "live";
	} catch (error) {
		if (processAbsent(error))
			return await missingLeaderState(expected, cwd, queries, null);
		const result = (
			error as Error & {
				result?: { code: number; stderr: string };
			}
		).result;
		if (
			result?.code === 1 ||
			/no such process|not found/i.test(result?.stderr ?? "")
		) {
			return await missingLeaderState(expected, cwd, queries, null);
		}
		if (processDenied(error))
			return "inaccessible";
		return "ambiguous";
	}
}

function processAbsent(error: unknown): boolean {
	const failure = error as (NodeJS.ErrnoException & { syscall?: string }) | null;
	if (failure?.syscall?.startsWith("spawn")) return false;
	return failure?.code === "ENOENT" || failure?.code === "ESRCH" ||
		/cannot find a process|no such process|process (?:with|identifier|id|number)[^\n]*(?:not found|does not exist)/i.test(String(error));
}

function processDenied(error: unknown): boolean {
	return (error as NodeJS.ErrnoException | null)?.code === "EACCES" ||
		(error as NodeJS.ErrnoException | null)?.code === "EPERM" ||
		/access.*denied|permission denied/i.test(String(error));
}

async function missingLeaderState(
	expected: ProcessIdentity,
	cwd: string,
	queries: ProcessQueries = {},
	leaderStart?: string | null,
): Promise<HolderState> {
	if ((await (queries.boot ?? readBootId)(cwd)) !== expected.boot_id) return "reused";
	const platform = queries.platform ?? process.platform;
	if (platform === "win32" && expected.owned_processes === undefined) return "ambiguous";
	if (platform === "win32" && expected.started_at.startsWith("absent:") && expected.owned_processes?.length === 0) return "ambiguous";
	let recordedLive = false;
	let failed = false;
	let denied = false;
	const anchors = new Map<number, { old: string; current?: string }>([[expected.pid, { old: expected.started_at, ...(leaderStart ? { current: leaderStart } : {}) }]]);
	for (const owned of expected.owned_processes ?? []) {
		if (!anchors.has(owned.pid)) anchors.set(owned.pid, { old: owned.started_at });
	}
	await Promise.all(
		(expected.owned_processes ?? []).map(async (owned) => {
			try {
				const startedAt = await (queries.started ?? readStartedAt)(owned.pid, cwd);
				if (startedAt === owned.started_at) recordedLive = true;
				if (owned.pid !== expected.pid || leaderStart === undefined) {
					anchors.set(owned.pid, { old: owned.started_at, current: startedAt });
				}
			} catch (error) {
				if (processAbsent(error)) return;
				if (processDenied(error)) denied = true;
				else failed = true;
			}
		}),
	);
	if (recordedLive) return "live";
	if (denied) return "inaccessible";
	if (failed) return "ambiguous";
	if (platform === "win32") {
		try {
			const processes = await (queries.processes ?? windowsProcesses)(cwd);
			return windowsUnrecordedChildren(anchors, processes) ? "ambiguous" : "absent";
		} catch {
			return "ambiguous";
		}
	}
	if (expected.pgid === undefined) return "absent";
	try {
		const members = await (queries.group ?? processGroupMembers)(expected.pgid, cwd);
		return members.length > 0 ? "ambiguous" : "absent";
	} catch (error) {
		return processDenied(error) ? "inaccessible" : "ambiguous";
	}

	function windowsUnrecordedChildren(anchors: Map<number, { old: string; current?: string }>, processes: WindowsProcess[]): boolean {
		if (!Array.isArray(processes)) throw new Error("Windows process listing is unavailable");
		const byParent = new Map<number, WindowsProcess[]>();
		const seen = new Set<number>();
		for (const entry of processes) {
			if (!Number.isInteger(entry.pid) || entry.pid < 0 || !Number.isInteger(entry.parent) || entry.parent < 0 || seen.has(entry.pid))
				throw new Error("Windows process listing is malformed");
			seen.add(entry.pid);
			const children = byParent.get(entry.parent) ?? [];
			children.push(entry);
			byParent.set(entry.parent, children);
		}
		const queue = [...anchors];
		const visited = new Set(anchors.keys());
		let found = false;
		for (let index = 0; index < queue.length; index += 1) {
			const [parent, anchor] = queue[index]!;
			for (const process of byParent.get(parent) ?? []) {
				if (process.pid === parent) continue;
				const started = startTime(process.started);
				const old = startTime(anchor.old);
				const current = anchor.current === undefined ? undefined : startTime(anchor.current);
				if (started === null || old === null || current === null) return true;
				if (started < old || current !== undefined && started >= current) continue;
				// This process could have been spawned by the old parent after its snapshot.
				found = true;
				if (!visited.has(process.pid)) {
					visited.add(process.pid);
					queue.push([process.pid, { old: process.started! }]);
				}
			}
		}
		return found;
	}

	function startTime(value: string | null): bigint | null {
		if (typeof value !== "string" || !value) return null;
		const time = Date.parse(value);
		if (!Number.isFinite(time)) return null;
		const fraction = /\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/.exec(value)?.[1] ?? "";
		const remainder = Number(fraction.slice(3, 7).padEnd(4, "0"));
		return BigInt(time) * 10_000n + BigInt(remainder);
	}

	async function windowsProcesses(cwd: string): Promise<WindowsProcess[]> {
		const command = [
			"$ErrorActionPreference = 'Stop'",
			"$rows = @(Get-CimInstance Win32_Process | ForEach-Object {",
			"  $started = $null",
			"  if ($null -ne $_.CreationDate) { try { $started = $_.CreationDate.ToUniversalTime().ToString('o') } catch { } }",
			"  @{ pid = [int]$_.ProcessId; parent = [int]$_.ParentProcessId; started = $started }",
			"})",
			"@{ rows = $rows }",
		].join("; ");
		const result = await windowsQuery(command);
		if (!result || typeof result !== "object" || !("rows" in result) || !Array.isArray(result.rows) || !result.rows.length)
			throw new Error(`Windows process listing is unavailable in ${cwd}`);
		return result.rows as WindowsProcess[];
	}
}

export async function stopProcessIdentity(
	identity: ProcessIdentity,
	cwd: string,
): Promise<boolean> {
	const state = await probeProcessIdentity(identity, cwd);
	const owned = await mergeOwnedProcesses(identity, cwd, [], state === "live");
	if (state !== "live" && owned.length === 0)
		return state === "absent" || state === "reused";
	if (process.platform !== "win32") {
		await signalOwnedProcesses(identity, owned, "SIGTERM", cwd);
	} else {
		for (const target of owned) {
			if (!(await ownedProcessMatches(target, cwd))) continue;
			await runTool({
				command: "taskkill",
				args: ["/T", "/F", "/PID", String(target.pid)],
				cwd,
				allowFailure: true,
			});
		}
	}
	const first = await waitForOwnedGone(identity, owned, cwd, 10_000);
	if (first) return true;
	if (process.platform !== "win32") {
		await signalOwnedProcesses(identity, owned, "SIGKILL", cwd);
	} else {
		for (const target of await mergeOwnedProcesses(
			identity,
			cwd,
			owned,
			false,
		)) {
			if (!(await ownedProcessMatches(target, cwd))) continue;
			await runTool({
				command: "taskkill",
				args: ["/T", "/F", "/PID", String(target.pid)],
				cwd,
				allowFailure: true,
			});
		}
	}
	const confirmed = await mergeOwnedProcesses(identity, cwd, owned, false);
	return await waitForOwnedGone(identity, confirmed, cwd, 10_000);
}

async function signalOwnedProcesses(
	identity: ProcessIdentity,
	owned: Array<{ pid: number; started_at: string }>,
	signal: NodeJS.Signals,
	cwd: string,
): Promise<void> {
	if (identity.pgid !== undefined) {
		const ownedGroupAlive = await Promise.all(
			owned.map((target) => ownedProcessMatches(target, cwd)),
		);
		if (!ownedGroupAlive.some(Boolean)) return;
		try {
			process.kill(-identity.pgid, signal);
			return;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
		}
	}
	for (const target of owned) {
		if (!(await ownedProcessMatches(target, cwd))) continue;
		try {
			process.kill(target.pid, signal);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
		}
	}
}

async function ownedProcessMatches(
	target: { pid: number; started_at: string },
	cwd: string,
): Promise<boolean> {
	return (
		(await readStartedAt(target.pid, cwd).catch(() => null)) ===
		target.started_at
	);
}

async function waitForOwnedGone(
	identity: ProcessIdentity,
	owned: Array<{ pid: number; started_at: string }>,
	cwd: string,
	timeoutMs: number,
): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const live = await Promise.all(
			owned.map(async (process) => {
				const started = await readStartedAt(process.pid, cwd).catch(() => null);
				return started === process.started_at;
			}),
		);
		if (
			live.every((value) => !value) &&
			(process.platform === "win32" ||
				identity.pgid === undefined ||
				(await processGroupMembers(identity.pgid, cwd)).length === 0)
		) {
			return true;
		}
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	return false;
}

async function mergeOwnedProcesses(
	identity: ProcessIdentity,
	cwd: string,
	known: Array<{ pid: number; started_at: string }> = [],
	captureCurrent = true,
): Promise<Array<{ pid: number; started_at: string }>> {
	const merged = new Map<string, { pid: number; started_at: string }>();
	for (const process of [
		...(identity.owned_processes ?? []),
		...known,
		...(captureCurrent ? await captureOwnedProcesses(identity, cwd) : []),
	]) {
		merged.set(`${process.pid}:${process.started_at}`, process);
	}
	return [...merged.values()].sort((a, b) => a.pid - b.pid);
}

async function captureOwnedProcesses(
	identity: ProcessIdentity,
	cwd: string,
): Promise<Array<{ pid: number; started_at: string }>> {
	const pids =
		process.platform === "win32"
			? await windowsProcessTree(identity.pid)
			: identity.pgid !== undefined
				? await processGroupMembers(identity.pgid, cwd)
				: await posixProcessTree(identity.pid, cwd);
	const owned: Array<{ pid: number; started_at: string }> = [];
	for (const pid of new Set([identity.pid, ...pids])) {
		try {
			owned.push({ pid, started_at: await readStartedAt(pid, cwd) });
		} catch (error) {
			const result = (error as Error & { result?: { stderr?: string } }).result;
			const missing =
				(error as NodeJS.ErrnoException).code === "ENOENT" ||
				/no such process|not found|does not exist|cannot find a process/i.test(
					`${error}\n${result?.stderr ?? ""}`,
				);
			if (!missing) throw error;
		}
	}
	return owned;
}

async function posixProcessTree(pid: number, cwd: string): Promise<number[]> {
	const result = await runTool({
		command: "ps",
		args: ["-axo", "pid=,ppid="],
		cwd,
		allowFailure: true,
	});
	if (result.code !== 0) throw new Error(`ps process tree query failed: ${result.stderr.trim() || result.code}`);
	const children = new Map<number, number[]>();
	for (const line of result.stdout.split(/\r?\n/)) {
		const [child, parent] = line.trim().split(/\s+/).map(Number);
		if (
			child === undefined ||
			parent === undefined ||
			!Number.isInteger(child) ||
			!Number.isInteger(parent)
		)
			continue;
		const rows = children.get(parent) ?? [];
		rows.push(child);
		children.set(parent, rows);
	}
	const found = new Set([pid]);
	const queue = [pid];
	while (queue.length > 0) {
		const parent = queue.shift();
		if (parent === undefined) break;
		for (const child of children.get(parent) ?? []) {
			if (!found.has(child)) {
				found.add(child);
				queue.push(child);
			}
		}
	}
	return [...found];
}

async function processGroupMembers(
	pgid: number,
	cwd: string,
): Promise<number[]> {
	const result = await runTool({
		command: "ps",
		args: ["-axo", "pid=,pgid="],
		cwd,
		allowFailure: true,
	});
	if (result.code !== 0) throw new Error(`ps process group query failed: ${result.stderr.trim() || result.code}`);
	return result.stdout
		.split(/\r?\n/)
		.map((line) => line.trim().split(/\s+/).map(Number))
		.filter(
			(row): row is [number, number] =>
				row.length === 2 &&
				Number.isInteger(row[0]) &&
				Number.isInteger(row[1]) &&
				row[1] === pgid,
		)
		.map(([pid]) => pid);
}

async function windowsProcessTree(pid: number): Promise<number[]> {
	const command = [
		`$root = ${pid}`,
		"$rows = Get-CimInstance Win32_Process",
		"$wanted = [System.Collections.Generic.HashSet[int]]::new()",
		"$queue = [System.Collections.Generic.Queue[int]]::new()",
		"$queue.Enqueue($root)",
		"while ($queue.Count -gt 0) {",
		"  $parent = $queue.Dequeue()",
		"  [void]$wanted.Add($parent)",
		"  foreach ($row in $rows) {",
		"    if ([int]$row.ParentProcessId -eq $parent -and $wanted.Add([int]$row.ProcessId)) { $queue.Enqueue([int]$row.ProcessId) }",
		"  }",
		"}",
		"$wanted | Sort-Object",
	].join("; ");
	const result = await windowsQuery(command);
	const pids = Array.isArray(result) ? result : [result];
	return pids.map(Number).filter((pid) => Number.isInteger(pid) && pid > 0);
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
	windowsBoot ??= windowsQuery(
		"(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o')",
	).then(String);
	return await windowsBoot;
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
			allowFailure: true,
		});
		const startedAt = result.stdout.trim();
		if (result.code === 1 && startedAt.length === 0) {
			const error = new Error(`process ${pid} is absent`);
			(error as NodeJS.ErrnoException).code = "ENOENT";
			throw error;
		}
		if (result.code !== 0) {
			const detail = result.stderr.trim() || `exited with ${result.code}`;
			throw new Error(`ps -o lstart= -p ${pid} ${detail}`);
		}
		if (!startedAt) {
			const error = new Error(`process ${pid} is absent`);
			(error as NodeJS.ErrnoException).code = "ENOENT";
			throw error;
		}
		return startedAt;
	}
	try {
		process.kill(pid, 0);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ESRCH") {
			(error as NodeJS.ErrnoException).code = "ENOENT";
			throw error;
		}
	}
	return String(
		await windowsQuery(
			`$ErrorActionPreference = 'Stop'; $p = Get-Process -Id ${pid}; $p.StartTime.ToUniversalTime().ToString('o')`,
		),
	);
}

async function readCommand(
	pid: number,
	cwd: string,
	allowAbsent = false,
): Promise<string | null> {
	const result = await runTool({
		command: "ps",
		args: ["-o", "comm=", "-p", String(pid)],
		cwd,
		allowFailure: true,
	});
	if (result.code !== 0) {
		if (allowAbsent) return null;
		const detail = result.stderr.trim() || `exited with ${result.code}`;
		throw new Error(`ps -o comm= -p ${pid} ${detail}`);
	}
	return result.stdout.trim();
}
