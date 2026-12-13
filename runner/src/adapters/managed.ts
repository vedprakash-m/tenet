import { type ChildProcessByStdio, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { captureProcessIdentity, stopProcessIdentity } from "../process.js";
import type {
	AdapterLaunch,
	AdapterOutput,
	AdapterStart,
	AdapterStatus,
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

export async function startManaged(
	command: string,
	args: string[],
	input: AdapterLaunch,
	parse: OutputParser,
	writeTranscript: TranscriptWriter = async (filename, content) => {
		await appendFile(filename, content, "utf8");
	},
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
	if (child.pid === undefined) throw new Error(`Failed to start ${command}`);
	let closeResolve = () => {};
	const closed = new Promise<void>((resolve) => {
		closeResolve = resolve;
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
	child.once("error", (error) => {
		run.failed = error;
	});
	child.once("close", (code) => {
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
				closeResolve();
			}
		})();
	});
	const processIdentity = await captureProcessIdentity(
		child.pid,
		command,
		input.workdir,
		process.platform !== "win32",
	);
	return { run_id: runId, process_identity: processIdentity };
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
