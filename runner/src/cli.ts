#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { asRunnerError, RunnerError } from "./errors.js";
import type { AdapterName } from "./types.js";

export type CliOptions = {
	argv: string[];
	cwd?: string;
	stdin?: NodeJS.ReadableStream;
	stdout?: NodeJS.WritableStream;
	stderr?: NodeJS.WritableStream;
	now?: () => Date;
};

type Parsed = {
	command: string;
	positional: string[];
	values: Map<string, string>;
	flags: Set<string>;
};

const valueOptions = new Set([
	"--cwd",
	"--adapter",
	"--until",
	"--wait-minutes",
	"--parallel",
	"--title",
	"--type",
	"--work-type",
	"--lane",
	"--base",
	"--qualify",
]);

export async function runCli(options: CliOptions): Promise<number> {
	const stdout = options.stdout ?? process.stdout;
	const stderr = options.stderr ?? process.stderr;
	try {
		const parsed = parse(options.argv);
		const cwd = path.resolve(
			parsed.values.get("--cwd") ?? options.cwd ?? process.cwd(),
		);
		const json = parsed.flags.has("--json");
		if (parsed.flags.has("--version")) {
			stdout.write(`${version()}\n`);
			return 0;
		}
		if (
			parsed.flags.has("--help") ||
			parsed.command === "help" ||
			!parsed.command
		) {
			stdout.write(help());
			return 0;
		}
		let result: unknown;
		let exitCode = 0;
		if (parsed.command === "start") {
			const { aggregateExit, start } = await import("./runner.js");
			const adapter = parsed.values.get("--adapter") as AdapterName | undefined;
			if (
				adapter !== undefined &&
				!["claude-code", "copilot-cli", "command"].includes(adapter)
			) {
				throw usage("--adapter must be claude-code, copilot-cli or command");
			}
			const until = parsed.values.get("--until") as
				| "approval"
				| "pull-request"
				| "done"
				| undefined;
			if (
				until !== undefined &&
				!["approval", "pull-request", "done"].includes(until)
			) {
				throw usage("--until must be approval, pull-request or done");
			}
			const parallel = optionalPositive(parsed, "--parallel") ?? 1;
			const waitMinutes = optionalNonnegative(parsed, "--wait-minutes") ?? 0;
			const isNew = parsed.flags.has("--new");
			if (isNew && parsed.positional.length > 0) {
				throw usage("start --new does not take a work selector");
			}
			if (!isNew && parsed.positional.length === 0) {
				throw usage("start needs at least one work selector");
			}
			const adapterName = adapter;
			const newInput = isNew
				? {
						title: required(parsed, "--title"),
						type: required(parsed, "--type"),
						workType: required(parsed, "--work-type"),
						...(parsed.values.get("--lane") !== undefined
							? { lane: lane(parsed.values.get("--lane") ?? "") }
							: {}),
						...(parsed.values.get("--base") !== undefined
							? { base: parsed.values.get("--base") ?? "" }
							: {}),
					}
				: undefined;
			result = await start({
				cwd,
				stdin: options.stdin ?? process.stdin,
				stdout,
				...(options.now ? { now: options.now } : {}),
				...(!isNew ? { works: parsed.positional } : {}),
				...(adapterName !== undefined ? { adapter: adapterName } : {}),
				...(until !== undefined ? { until } : {}),
				waitMinutes,
				parallel,
				allowUntested: parsed.flags.has("--allow-untested"),
				keepTranscripts: parsed.flags.has("--keep-transcripts"),
				...(newInput ? { newWork: newInput } : {}),
			});
			exitCode = aggregateExit(result as Parameters<typeof aggregateExit>[0]);
		} else if (parsed.command === "status") {
			const { status } = await import("./runner.js");
			if (parsed.positional.length === 0)
				throw usage("status needs at least one work selector");
			result = await status({ cwd, works: parsed.positional });
		} else if (parsed.command === "stop") {
			const { stop } = await import("./runner.js");
			if (parsed.positional.length !== 1)
				throw usage("stop needs one work selector");
			result = await stop({
				cwd,
				work: parsed.positional[0] ?? "",
				releaseUncertain: parsed.flags.has("--release-uncertain"),
			});
		} else if (parsed.command === "doctor") {
			const { loadConfig } = await import("./config.js");
			const { doctor } = await import("./doctor.js");
			if (parsed.positional.length > 0)
				throw usage("doctor does not take a work selector");
			const loaded = await loadConfig(cwd);
			const qualify = parsed.values.get("--qualify") as AdapterName | undefined;
			if (
				qualify !== undefined &&
				!["claude-code", "copilot-cli", "command"].includes(qualify)
			) {
				throw usage("--qualify must name a supported adapter");
			}
			result = await doctor(loaded.checkout, loaded.config, qualify);
		} else {
			throw usage(`Unknown command: ${parsed.command}`);
		}
		if (json) {
			stdout.write(
				`${JSON.stringify({
					ok: exitCode === 0,
					command: `tenet-runner ${parsed.command}`,
					version: version(),
					result,
					errors: [],
				})}\n`,
			);
		} else {
			stdout.write(`${JSON.stringify(result, null, 2)}\n`);
		}
		return exitCode;
	} catch (error) {
		const failure = asRunnerError(error);
		if (options.argv.includes("--json")) {
			stdout.write(
				`${JSON.stringify({
					ok: false,
					command: "tenet-runner",
					version: version(),
					result: null,
					errors: [
						{
							code: failure.code,
							severity: "error",
							rule: null,
							file: failure.file,
							line: null,
							message: failure.message,
							fix: failure.fix,
						},
					],
				})}\n`,
			);
		} else {
			stderr.write(
				`${failure.code}: ${failure.message}\nFix: ${failure.fix}\n`,
			);
		}
		return failure.exitCode;
	}
}

function parse(argv: string[]): Parsed {
	const positional: string[] = [];
	const values = new Map<string, string>();
	const flags = new Set<string>();
	let command = "";
	for (let index = 0; index < argv.length; index += 1) {
		const token = argv[index] ?? "";
		if (token.startsWith("-")) {
			if (valueOptions.has(token)) {
				const value = argv[index + 1];
				if (value === undefined || value.startsWith("-"))
					throw usage(`${token} needs a value`);
				values.set(token, value);
				index += 1;
			} else if (
				[
					"--json",
					"--new",
					"--allow-untested",
					"--keep-transcripts",
					"--release-uncertain",
					"--version",
					"--help",
					"-h",
				].includes(token)
			) {
				flags.add(token === "-h" ? "--help" : token);
			} else {
				throw usage(`Unknown flag: ${token}`);
			}
			continue;
		}
		if (!command) command = token;
		else positional.push(token);
	}
	return { command, positional, values, flags };
}

function required(parsed: Parsed, option: string): string {
	const value = parsed.values.get(option);
	if (!value) throw usage(`${option} is required with --new`);
	return value;
}

function optionalPositive(parsed: Parsed, option: string): number | undefined {
	const raw = parsed.values.get(option);
	if (raw === undefined) return undefined;
	const value = Number(raw);
	if (!Number.isInteger(value) || value < 1)
		throw usage(`${option} must be a positive integer`);
	return value;
}

function optionalNonnegative(
	parsed: Parsed,
	option: string,
): number | undefined {
	const raw = parsed.values.get(option);
	if (raw === undefined) return undefined;
	const value = Number(raw);
	if (!Number.isInteger(value) || value < 0)
		throw usage(`${option} must be zero or a positive integer`);
	return value;
}

function lane(value: string): "quick" | "careful" | "deep" {
	if (value === "quick" || value === "careful" || value === "deep")
		return value;
	throw usage("--lane must be quick, careful or deep");
}

function usage(message: string): RunnerError {
	return new RunnerError("TN-USAGE-RUNNER", message, {
		exitCode: 2,
		fix: "Run tenet-runner --help.",
	});
}

export function version(): string {
	const manifest = JSON.parse(
		readFileSync(
			path.join(
				path.dirname(fileURLToPath(import.meta.url)),
				"..",
				"package.json",
			),
			"utf8",
		),
	) as { version: string };
	return manifest.version;
}

export function help(): string {
	return [
		"Usage: tenet-runner <command> [options]",
		"",
		"Commands:",
		"  start <work>... [--adapter <name>] [--until approval|pull-request|done]",
		"  start --new --title <title> --type <type> --work-type <type> [--lane quick|careful|deep] [--base <branch>]",
		"  status <work>...",
		"  stop <work> [--release-uncertain]",
		"  doctor [--qualify <adapter>]",
		"",
		"Options: --wait-minutes <n> --parallel <n> --allow-untested --keep-transcripts --json --cwd <path>",
		"",
	].join("\n");
}

const isEntrypoint =
	process.argv[1] &&
	realpathSync(path.resolve(process.argv[1])) ===
		realpathSync(fileURLToPath(import.meta.url));
if (isEntrypoint) {
	process.exitCode = await runCli({ argv: process.argv.slice(2) });
}
