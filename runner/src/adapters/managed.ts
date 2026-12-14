import { type ChildProcessByStdio, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import {
	HostLaunchStoppedError,
	UncertainHostStopError,
} from "../errors.js";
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
	const child = spawn(command, args, {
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
		throw new HostLaunchStoppedError(await launchError);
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
					run.failed = error instanceof Error ? error : new Error(String(error));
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
				if (run.launched && !run.cancelRequested)
					retireRun(runId, run);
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
				throw new Error("Process identity could not be recaptured for cleanup.");
			}
		} catch (cleanupError) {
			throw new UncertainHostStopError(
				captureError,
				cleanupError,
			);
		} finally {
			runs.delete(runId);
		}
		throw new HostLaunchStoppedError(captureError);
	}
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
			args: [
				...(force ? ["/F"] : []),
				"/T",
				"/PID",
				String(pid),
			],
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
