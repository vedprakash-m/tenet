import { type ChildProcessByStdio, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	access,
	appendFile,
	mkdir,
	mkdtemp,
	rm,
	writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { HostLaunchStoppedError, UncertainHostStopError } from "../errors.js";
import { captureProcessIdentity, stopProcessIdentity } from "../process.js";
import { runTool } from "../tools.js";
import type {
	AdapterLaunch,
	AdapterOutput,
	AdapterStart,
	AdapterStatus,
	ProcessIdentity,
	Usage,
} from "../types.js";

type OutputParser = (
	stdout: string,
	exitCode: number,
) =>
	| {
			output: AdapterOutput;
			status: AdapterStatus;
	  }
	| Promise<{
			output: AdapterOutput;
			status: AdapterStatus;
	  }>;

type ManagedRun = {
	child: ChildProcessByStdio<null, Readable, Readable>;
	closed: Promise<void>;
	transcriptWrites: Promise<void>;
	parse: OutputParser;
	stdout: string;
	stderr: string;
	exitCode: number | null;
	output?: AdapterOutput;
	usage?: Usage;
	failed?: Error;
	cancelled?: boolean;
	cancelRequested?: boolean;
	abandoned?: boolean;
	cancellation?: Promise<boolean>;
	launched?: boolean;
	discardWhenTerminal?: boolean;
	terminal: Promise<TerminalRun>;
	resolveTerminal: (terminal: TerminalRun) => void;
};

type TerminalRun = {
	status: AdapterStatus;
	output?: AdapterOutput;
	failed?: Error;
	statusConsumed?: boolean;
	resultConsumed?: boolean;
};

const runs = new Map<string, ManagedRun>();
const terminalRuns = new Map<string, TerminalRun>();
const terminalHistory = new Map<string, TerminalRun>();
const terminalHistoryLimit = 8;
const maxCapture = 16 * 1024 * 1024;
type TranscriptWriter = (filename: string, content: string) => Promise<void>;
type ProcessIdentityCapture = (
	pid: number,
	commandHint: string,
	cwd: string,
	ownsGroup?: boolean,
) => Promise<ProcessIdentity>;
type ProcessIdentityStop = (
	identity: ProcessIdentity,
	cwd: string,
) => Promise<boolean>;

export async function startManaged(
	command: string,
	args: string[],
	input: AdapterLaunch,
	parse: OutputParser,
	writeTranscript: TranscriptWriter = async (filename, content) => {
		await appendFile(filename, content, "utf8");
	},
	captureIdentity: ProcessIdentityCapture = captureProcessIdentity,
): Promise<AdapterStart> {
	const runId = randomUUID();
	if (input.keep_transcript) {
		await mkdir(path.dirname(input.log_path), { recursive: true });
	}
	const launch =
		process.platform === "win32"
			? await windowsJobLaunch(command, args, input.workdir)
			: {
					command,
					args,
					cleanup: async () => {},
				};
	const child = spawn(launch.command, launch.args, {
		cwd: input.workdir,
		env: {
			...process.env,
			...input.environment,
			...("environment" in launch ? launch.environment : {}),
			...(process.platform === "win32" ? { MSYS_NO_PATHCONV: "1" } : {}),
		},
		shell: false,
		detached: process.platform !== "win32",
		windowsHide: true,
		stdio: ["ignore", "pipe", "pipe"],
	});
	let resolveLaunchError: (error: Error) => void = () => {};
	const launchError = new Promise<Error>((resolve) => {
		resolveLaunchError = resolve;
	});
	let spawnedRun: ManagedRun | undefined;
	child.once("error", (error) => {
		if (spawnedRun) spawnedRun.failed = error;
		resolveLaunchError(error);
	});
	const pid = child.pid;
	if (pid === undefined) {
		const error = await launchError;
		await launch.cleanup();
		throw new HostLaunchStoppedError(error);
	}
	let closeResolve = () => {};
	const closed = new Promise<void>((resolve) => {
		closeResolve = resolve;
	});
	let processCloseResolve = () => {};
	const processClosed = new Promise<void>((resolve) => {
		processCloseResolve = resolve;
	});
	let resolveTerminal: (terminal: TerminalRun) => void = () => {};
	const terminal = new Promise<TerminalRun>((resolve) => {
		resolveTerminal = resolve;
	});
	const run: ManagedRun = {
		child,
		closed,
		transcriptWrites: Promise.resolve(),
		parse,
		stdout: "",
		stderr: "",
		exitCode: null,
		terminal,
		resolveTerminal,
	};
	spawnedRun = run;
	runs.set(runId, run);
	const append = (target: "stdout" | "stderr", chunk: string) => {
		if (run[target].length + chunk.length <= maxCapture) run[target] += chunk;
		else if (!run.failed)
			run.failed = new Error("Adapter output exceeded 16 MiB");
	};
	child.stdout.setEncoding("utf8");
	child.stderr.setEncoding("utf8");
	child.stdout.on("data", (chunk: string) => append("stdout", chunk));
	child.stderr.on("data", (chunk: string) => append("stderr", chunk));
	if (input.keep_transcript) {
		const secretValues = Object.entries({
			...process.env,
			...input.environment,
		})
			.filter(([name]) => /(TOKEN|KEY|SECRET|PASSWORD)/.test(name))
			.flatMap(([, value]) => (value ? [value] : []));
		const writeMasked = async (stream: string, chunk: string) => {
			let masked = chunk;
			for (const secret of secretValues)
				masked = masked.replaceAll(secret, "[redacted]");
			await writeTranscript(input.log_path, `[${stream}] ${masked}`);
		};
		const queueTranscript = (stream: string, chunk: string) => {
			run.transcriptWrites = run.transcriptWrites
				.then(() => writeMasked(stream, chunk))
				.catch((error) => {
					run.failed =
						error instanceof Error ? error : new Error(String(error));
				});
		};
		child.stdout.on("data", (chunk: string) => {
			queueTranscript("stdout", chunk);
		});
		child.stderr.on("data", (chunk: string) => {
			queueTranscript("stderr", chunk);
		});
	}
	child.once("close", (code) => {
		processCloseResolve();
		void (async () => {
			await run.transcriptWrites;
			run.exitCode = code ?? 1;
			try {
				const parsed = await parse(run.stdout, run.exitCode);
				run.output = parsed.output;
				if (parsed.status.usage) run.usage = parsed.status.usage;
				if (parsed.status.state === "failed") {
					run.failed = new Error(`Adapter exited with ${run.exitCode}`);
				}
			} catch (error) {
				run.failed = error instanceof Error ? error : new Error(String(error));
			} finally {
				try {
					await launch.cleanup();
				} catch (error) {
					if (!run.failed)
						run.failed =
							error instanceof Error ? error : new Error(String(error));
				}
				if (run.launched && !run.cancelRequested) retireRun(runId, run);
				closeResolve();
			}
		})();
	});
	try {
		const processIdentity = await captureIdentity(
			pid,
			command,
			input.workdir,
			process.platform !== "win32",
		);
		run.launched = true;
		await publishCompletedRun(runId, run);
		return { run_id: runId, process_identity: processIdentity };
	} catch (captureError) {
		run.abandoned = true;
		run.cancelRequested = false;
		try {
			const confirmed = await terminateFailedLaunch(
				child,
				command,
				input.workdir,
				processClosed,
				captureIdentity,
			);
			if (!confirmed) {
				throw new Error(
					"Process identity could not be recaptured for cleanup.",
				);
			}
		} catch (cleanupError) {
			throw new UncertainHostStopError(captureError, cleanupError);
		} finally {
			runs.delete(runId);
		}
		throw new HostLaunchStoppedError(captureError);
	}
}

async function windowsJobLaunch(
	command: string,
	args: string[],
	cwd: string,
): Promise<{
	command: string;
	args: string[];
	environment: Record<string, string>;
	cleanup: () => Promise<void>;
}> {
	const executable = await resolveWindowsExecutable(command, cwd);
	const extension = path.extname(executable).toLowerCase();
	let jobCommand = executable;
	let jobArgs = args;
	let jobArgumentLine: string | undefined;
	const environment: Record<string, string> = {};
	if (extension === ".cmd" || extension === ".bat") {
		jobCommand = process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe";
		jobArgs = [];
		const prefix = `TENET_BATCH_${randomUUID().replaceAll("-", "")}`;
		const values = [executable, ...args].map(quoteWindowsBatchArgument);
		const variables = values.map((value, index) => {
			const name = `${prefix}_${index}`;
			environment[name] = value;
			return `%${name}%`;
		});
		jobArgumentLine = `/d /s /c "${variables.join(" ")}"`;
	} else if (extension === ".ps1") {
		jobCommand = "powershell.exe";
		jobArgs = [
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-File",
			executable,
			...args,
		];
	}
	const directory = await mkdtemp(path.join(os.tmpdir(), "tenet-job-"));
	const spec = path.join(directory, "launch.json");
	await writeFile(
		spec,
		JSON.stringify({
			command: jobCommand,
			args: jobArgs,
			...(jobArgumentLine !== undefined
				? { argument_line: jobArgumentLine }
				: {}),
			cwd,
		}),
		"utf8",
	);
	const script = windowsJobScript(spec);
	return {
		command: "powershell.exe",
		environment,
		args: [
			"-NoProfile",
			"-NonInteractive",
			"-OutputFormat",
			"Text",
			"-EncodedCommand",
			Buffer.from(script, "utf16le").toString("base64"),
		],
		cleanup: async () => {
			await rm(directory, { recursive: true, force: true });
		},
	};
}

function quoteWindowsBatchArgument(value: string): string {
	const escaped = value.replace(/(\\+)$/, "$1$1").replaceAll('"', '""');
	return `"${escaped}"`;
}

async function resolveWindowsExecutable(
	command: string,
	cwd: string,
): Promise<string> {
	const extensions = (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD;.PS1")
		.split(";")
		.filter(Boolean);
	if (!extensions.some((extension) => extension.toUpperCase() === ".PS1")) {
		extensions.push(".PS1");
	}
	const hasExtension = path.extname(command) !== "";
	const variants = hasExtension
		? [command]
		: [...extensions.map((extension) => `${command}${extension}`), command];
	const directories =
		path.isAbsolute(command) || /[\\/]/.test(command)
			? [""]
			: [cwd, ...(process.env.PATH ?? "").split(";").filter(Boolean)];
	for (const directory of directories) {
		for (const variant of variants) {
			const candidate =
				directory === ""
					? path.resolve(cwd, variant)
					: path.join(directory, variant);
			try {
				await access(candidate);
				return candidate;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
		}
	}
	const error = new Error(`spawn ${command} ENOENT`) as NodeJS.ErrnoException;
	error.code = "ENOENT";
	throw error;
}

function windowsJobScript(spec: string): string {
	const escaped = spec.replaceAll("'", "''");
	return `
$ErrorActionPreference = "Stop"
$specPath = '${escaped}'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class TenetWindowsJob {
    private const uint CREATE_SUSPENDED = 0x00000004;
    private const int STARTF_USESTDHANDLES = 0x00000100;
    private const int STD_INPUT_HANDLE = -10;
    private const int STD_OUTPUT_HANDLE = -11;
    private const int STD_ERROR_HANDLE = -12;
    private const uint INFINITE = 0xffffffff;
    private const int JobObjectExtendedLimitInformation = 9;
    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

    [StructLayout(LayoutKind.Sequential)]
    private struct STARTUPINFO {
        public uint cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public uint dwX;
        public uint dwY;
        public uint dwXSize;
        public uint dwYSize;
        public uint dwXCountChars;
        public uint dwYCountChars;
        public uint dwFillAttribute;
        public int dwFlags;
        public ushort wShowWindow;
        public ushort cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION {
        public IntPtr hProcess;
        public IntPtr hThread;
        public uint dwProcessId;
        public uint dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int type, IntPtr information, uint length);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(IntPtr job, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcess(string application, string commandLine, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint creationFlags, IntPtr environment, string currentDirectory, ref STARTUPINFO startup, out PROCESS_INFORMATION process);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GetStdHandle(int standard);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr process, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    public static int Run(string fileName, string arguments, string cwd) {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Win32Exception();
        IntPtr info = IntPtr.Zero;
        PROCESS_INFORMATION process = new PROCESS_INFORMATION();
        try {
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            info = Marshal.AllocHGlobal(Marshal.SizeOf(limits));
            Marshal.StructureToPtr(limits, info, false);
            if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, info, (uint)Marshal.SizeOf(limits))) throw new Win32Exception();

            STARTUPINFO startup = new STARTUPINFO();
            startup.cb = (uint)Marshal.SizeOf(startup);
            startup.dwFlags = STARTF_USESTDHANDLES;
            startup.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
            startup.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
            startup.hStdError = GetStdHandle(STD_ERROR_HANDLE);
            string commandLine = Quote(fileName) + (String.IsNullOrEmpty(arguments) ? "" : " " + arguments);
            if (!CreateProcess(fileName, commandLine, IntPtr.Zero, IntPtr.Zero, true, CREATE_SUSPENDED, IntPtr.Zero, cwd, ref startup, out process)) throw new Win32Exception();
            if (!AssignProcessToJobObject(job, process.hProcess)) {
                TerminateProcess(process.hProcess, 1);
                throw new Win32Exception();
            }
            if (ResumeThread(process.hThread) == 0xffffffff) throw new Win32Exception();
            WaitForSingleObject(process.hProcess, INFINITE);
            uint exitCode;
            if (!GetExitCodeProcess(process.hProcess, out exitCode)) throw new Win32Exception();
            return (int)exitCode;
        } finally {
            TerminateJobObject(job, 1);
            if (process.hThread != IntPtr.Zero) CloseHandle(process.hThread);
            if (process.hProcess != IntPtr.Zero) CloseHandle(process.hProcess);
            if (info != IntPtr.Zero) Marshal.FreeHGlobal(info);
            CloseHandle(job);
        }
    }

    private static string Quote(string value) {
        var quoted = new StringBuilder();
        quoted.Append('"');
        var backslashes = 0;
        foreach (char current in value) {
            if (current == '\\\\') {
                backslashes += 1;
                continue;
            }
            if (current == '"') {
                quoted.Append('\\\\', (backslashes * 2) + 1);
                quoted.Append('"');
            } else {
                quoted.Append('\\\\', backslashes);
                quoted.Append(current);
            }
            backslashes = 0;
        }
        quoted.Append('\\\\', backslashes * 2);
        quoted.Append('"');
        return quoted.ToString();
    }
}
'@
$launch = Get-Content -LiteralPath $specPath -Raw | ConvertFrom-Json
$argumentLine = if ($null -ne $launch.argument_line) {
    [string]$launch.argument_line
} else {
    $quoted = foreach ($argument in @($launch.args)) {
        if ($argument -eq "") {
            '""'
        } elseif ($argument -notmatch '[\\s"]') {
            [string]$argument
        } else {
            $escaped = [regex]::Replace([string]$argument, '(\\\\*)"', '$1$1\\"')
            $escaped = [regex]::Replace($escaped, '(\\\\+)$', '$1$1')
            '"' + $escaped + '"'
        }
    }
    [string]($quoted -join ' ')
}
exit [TenetWindowsJob]::Run([string]$launch.command, $argumentLine, [string]$launch.cwd)
`;
}

async function terminateFailedLaunch(
	child: ChildProcessByStdio<null, Readable, Readable>,
	command: string,
	cwd: string,
	closed: Promise<void>,
	captureIdentity: ProcessIdentityCapture,
): Promise<boolean> {
	const pid = child.pid;
	if (pid === undefined) return false;
	let confirmed = false;
	try {
		const identity = await captureIdentity(
			pid,
			command,
			cwd,
			process.platform !== "win32",
		);
		confirmed = await stopProcessIdentity(identity, cwd);
	} catch {
		await terminateProcess(pid, child, cwd, true);
	}
	await settledWithin(closed, 10_000);
	return confirmed;
}

async function terminateProcess(
	pid: number,
	child: ChildProcessByStdio<null, Readable, Readable>,
	cwd: string,
	force: boolean,
): Promise<void> {
	if (process.platform === "win32") {
		await runTool({
			command: "taskkill",
			args: [...(force ? ["/F"] : []), "/T", "/PID", String(pid)],
			cwd,
			allowFailure: true,
		});
		return;
	}
	try {
		process.kill(-pid, force ? "SIGKILL" : "SIGTERM");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
		child.kill(force ? "SIGKILL" : "SIGTERM");
	}
}

async function settledWithin(
	promise: Promise<void>,
	timeoutMs: number,
): Promise<boolean> {
	return await Promise.race([
		promise.then(() => true),
		new Promise<false>((resolve) =>
			setTimeout(() => resolve(false), timeoutMs),
		),
	]);
}

export async function managedStatus(runId: string): Promise<AdapterStatus> {
	const terminal = terminalRuns.get(runId);
	if (terminal) return consumeTerminalStatus(runId, terminal);
	const historical = terminalHistory.get(runId);
	if (historical) return touchTerminal(runId, historical).status;
	const run = runs.get(runId);
	if (!run) throw unknownRun(runId);
	if (run.exitCode === null) return { state: "running" };
	return consumeTerminalStatus(runId, await run.terminal);
}

export async function managedResult(runId: string): Promise<AdapterOutput> {
	const terminal = terminalRuns.get(runId);
	if (terminal) return consumeTerminalResult(runId, terminal);
	const historical = terminalHistory.get(runId);
	if (historical)
		return terminalResult(touchTerminal(runId, historical), runId);
	const run = runs.get(runId);
	if (!run) throw unknownRun(runId);
	if (run.exitCode === null) throw unfinishedRun(runId);
	return consumeTerminalResult(runId, await run.terminal);
}

export async function cancelManaged(
	runId: string,
	cwd: string,
	stopIdentity: ProcessIdentityStop = stopProcessIdentity,
): Promise<boolean> {
	const run = runs.get(runId);
	if (!run) {
		const terminal = terminalRuns.get(runId);
		if (terminal) {
			terminal.statusConsumed = true;
			terminal.resultConsumed = true;
			retireConsumedTerminal(runId, terminal);
			return false;
		}
		if (terminalHistory.has(runId)) return false;
		throw unknownRun(runId);
	}
	if (run.cancellation) return await run.cancellation;
	const cancellation = cancelRun(runId, run, cwd, stopIdentity);
	run.cancellation = cancellation;
	try {
		const confirmed = await cancellation;
		if (!confirmed) delete run.cancellation;
		return confirmed;
	} catch (error) {
		delete run.cancellation;
		throw error;
	}
}

async function cancelRun(
	runId: string,
	run: ManagedRun,
	cwd: string,
	stopIdentity: ProcessIdentityStop,
): Promise<boolean> {
	if (run.child.pid === undefined) return true;
	run.cancelRequested = true;
	let confirmed: boolean;
	try {
		const identity = await captureProcessIdentity(
			run.child.pid,
			run.child.spawnargs[0] ?? "unknown",
			cwd,
			process.platform !== "win32",
		);
		confirmed = await stopIdentity(identity, cwd);
	} catch (error) {
		run.cancelRequested = false;
		run.discardWhenTerminal = true;
		await publishCompletedRun(runId, run);
		throw error;
	}
	if (confirmed) {
		run.cancelled = true;
		await run.closed;
		if (!run.usage && run.stdout) {
			try {
				const exitCode = run.exitCode;
				if (exitCode === null) return false;
				const parsed = await run.parse(run.stdout, exitCode);
				if (parsed.status.usage) run.usage = parsed.status.usage;
			} catch {
				// Cancellation may interrupt the structured output stream.
			}
		}
		retireRun(runId, run);
	} else {
		run.cancelRequested = false;
		run.discardWhenTerminal = true;
		await publishCompletedRun(runId, run);
	}
	return confirmed;
}

export function managedRunCounts(): {
	active: number;
	terminal: number;
	pending: number;
	retained: number;
	terminalizing: number;
	terminalLimit: number;
} {
	return {
		active: runs.size,
		terminal: terminalRuns.size + terminalHistory.size,
		pending: terminalRuns.size,
		retained: terminalHistory.size,
		terminalizing: [...runs.values()].filter((run) => run.exitCode !== null)
			.length,
		terminalLimit: terminalHistoryLimit,
	};
}

function retireRun(runId: string, run: ManagedRun): TerminalRun | undefined {
	const existing = terminalRuns.get(runId);
	if (existing) return existing;
	if (run.abandoned) return;
	const terminal: TerminalRun = {
		status: statusForRun(run),
		...(run.output ? { output: run.output } : {}),
		...(run.failed ? { failed: run.failed } : {}),
		...(run.discardWhenTerminal
			? { statusConsumed: true, resultConsumed: true }
			: {}),
	};
	terminalRuns.set(runId, terminal);
	runs.delete(runId);
	run.resolveTerminal(terminal);
	retireConsumedTerminal(runId, terminal);
	return terminal;
}

async function publishCompletedRun(
	runId: string,
	run: ManagedRun,
): Promise<void> {
	if (run.exitCode !== null) {
		await run.closed;
		retireRun(runId, run);
	}
}

function statusForRun(run: ManagedRun): AdapterStatus {
	if (run.cancelled)
		return {
			state: "cancelled",
			exit_code: run.exitCode,
			...(run.usage ? { usage: run.usage } : {}),
		};
	return run.failed
		? {
				state: "failed",
				exit_code: run.exitCode,
				...(run.usage ? { usage: run.usage } : {}),
			}
		: {
				state: "done",
				exit_code: run.exitCode,
				...(run.usage ? { usage: run.usage } : {}),
			};
}

function unknownRun(runId: string): Error {
	return new Error(`Unknown adapter run: ${runId}`);
}

function unfinishedRun(runId: string): Error {
	return new Error(`Adapter run ${runId} is not finished`);
}

function terminalResult(terminal: TerminalRun, runId: string): AdapterOutput {
	if (terminal.failed) throw terminal.failed;
	if (terminal.output) return terminal.output;
	throw unfinishedRun(runId);
}

function consumeTerminalStatus(
	runId: string,
	terminal: TerminalRun,
): AdapterStatus {
	terminal.statusConsumed = true;
	retireConsumedTerminal(runId, terminal);
	return terminal.status;
}

function consumeTerminalResult(
	runId: string,
	terminal: TerminalRun,
): AdapterOutput {
	terminal.resultConsumed = true;
	const result = terminalResult(terminal, runId);
	retireConsumedTerminal(runId, terminal);
	return result;
}

function retireConsumedTerminal(runId: string, terminal: TerminalRun): void {
	const requiresResult = terminal.status.state === "done";
	if (
		!terminal.statusConsumed ||
		(requiresResult && !terminal.resultConsumed) ||
		!terminalRuns.delete(runId)
	)
		return;
	terminalHistory.delete(runId);
	terminalHistory.set(runId, terminal);
	while (terminalHistory.size > terminalHistoryLimit) {
		const oldest = terminalHistory.keys().next().value;
		if (typeof oldest !== "string") break;
		terminalHistory.delete(oldest);
	}
}

function touchTerminal(runId: string, terminal: TerminalRun): TerminalRun {
	terminalHistory.delete(runId);
	terminalHistory.set(runId, terminal);
	return terminal;
}

export function outputDigest(value: string): string {
	return createHash("sha256").update(value, "utf8").digest("hex");
}
