import { type ChildProcessByStdio, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
};

const runs = new Map<string, ManagedRun>();
const maxCapture = 16 * 1024 * 1024;
type TranscriptWriter = (filename: string, content: string) => Promise<void>;
type ProcessIdentityCapture = (
	pid: number,
	commandHint: string,
	cwd: string,
	ownsGroup?: boolean,
) => Promise<ProcessIdentity>;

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
			...(process.platform === "win32" ? { MSYS_NO_PATHCONV: "1" } : {}),
		},
		shell: false,
		detached: process.platform !== "win32",
		windowsHide: true,
		stdio: ["ignore", "pipe", "pipe"],
	});
	if (child.pid === undefined) {
		await launch.cleanup();
		throw new Error(`Failed to start ${command}`);
	}
	let closeResolve = () => {};
	const closed = new Promise<void>((resolve) => {
		closeResolve = resolve;
	});
	let processCloseResolve = () => {};
	const processClosed = new Promise<void>((resolve) => {
		processCloseResolve = resolve;
	});
	const run: ManagedRun = {
		child,
		closed,
		transcriptWrites: Promise.resolve(),
		parse,
		stdout: "",
		stderr: "",
		exitCode: null,
	};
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
	child.once("error", (error) => {
		run.failed = error;
	});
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
				await launch.cleanup();
				closeResolve();
			}
		})();
	});
	try {
		const processIdentity = await captureIdentity(
			child.pid,
			command,
			input.workdir,
			process.platform !== "win32",
		);
		return { run_id: runId, process_identity: processIdentity };
	} catch (captureError) {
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
	cleanup: () => Promise<void>;
}> {
	const directory = await mkdtemp(path.join(os.tmpdir(), "tenet-job-"));
	const spec = path.join(directory, "launch.json");
	await writeFile(spec, JSON.stringify({ command, args, cwd }), "utf8");
	const script = windowsJobScript(spec);
	return {
		command: "powershell.exe",
		args: [
			"-NoProfile",
			"-NonInteractive",
			"-EncodedCommand",
			Buffer.from(script, "utf16le").toString("base64"),
		],
		cleanup: async () => {
			await rm(directory, { recursive: true, force: true });
		},
	};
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
$quoted = foreach ($argument in @($launch.args)) {
    if ($argument -eq "") {
        '""'
    } elseif ($argument -notmatch '[\\s"]') {
        [string]$argument
    } else {
        $escaped = [regex]::Replace([string]$argument, '(\\\\*)"', '$1$1\\\"')
        $escaped = [regex]::Replace($escaped, '(\\\\+)$', '$1$1')
        '"' + $escaped + '"'
    }
}
exit [TenetWindowsJob]::Run([string]$launch.command, [string]($quoted -join ' '), [string]$launch.cwd)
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
	const run = runs.get(runId);
	if (!run) throw new Error(`Unknown adapter run: ${runId}`);
	if (run.exitCode === null) return { state: "running" };
	await run.closed;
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

export async function managedResult(runId: string): Promise<AdapterOutput> {
	const run = runs.get(runId);
	if (!run) throw new Error(`Unknown adapter run: ${runId}`);
	if (run.failed) throw run.failed;
	if (!run.output) throw new Error(`Adapter run ${runId} is not finished`);
	return run.output;
}

export async function cancelManaged(
	runId: string,
	cwd: string,
): Promise<boolean> {
	const run = runs.get(runId);
	if (!run) throw new Error(`Unknown adapter run: ${runId}`);
	if (run.child.pid === undefined) return true;
	const identity = await captureProcessIdentity(
		run.child.pid,
		run.child.spawnargs[0] ?? "unknown",
		cwd,
		process.platform !== "win32",
	);
	const confirmed = await stopProcessIdentity(identity, cwd);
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
	}
	return confirmed;
}

export function outputDigest(value: string): string {
	return createHash("sha256").update(value, "utf8").digest("hex");
}
