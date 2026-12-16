import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { readYaml } from "@vedprakash-m/tenet";
import { commandErrorDetail, configError, RunnerError } from "./errors.js";
import { pathExists } from "./io.js";
import { git } from "./tools.js";
import type { AdapterName, RunnerConfig } from "./types.js";

const adapters = new Set<AdapterName>([
	"claude-code",
	"copilot-cli",
	"command",
]);

export async function mainCheckout(cwd: string): Promise<string> {
	try {
		const info = await stat(cwd);
		if (!info.isDirectory()) {
			throw new RunnerError(
				"TN-ENV-NOT-GIT",
				`Directory ${cwd} is not a Git repository.`,
				{
					exitCode: 3,
					fix: "Run git init or pass --cwd inside a Git repository.",
				},
			);
		}
	} catch (error) {
		if (error instanceof RunnerError) throw error;
		throw new RunnerError(
			"TN-ENV-NOT-GIT",
			`Directory ${cwd} was not found or is not accessible.`,
			{
				exitCode: 3,
				fix: "Pass --cwd pointing to an existing Git repository.",
			},
		);
	}
	const result = await git(
		cwd,
		["rev-parse", "--path-format=absolute", "--git-common-dir"],
		true,
	);
	if (result.code !== 0) {
		const detail =
			result.stderr.trim() ||
			result.stdout.trim() ||
			`exited with ${result.code}`;
		if (/not a git repository/i.test(detail)) {
			throw new RunnerError(
				"TN-ENV-NOT-GIT",
				`Directory ${cwd} is not a Git repository.`,
				{
					exitCode: 3,
					fix: "Run git init or pass --cwd inside a Git repository.",
				},
			);
		}
		throw new RunnerError(
			"TN-ENV-GIT-FAILED",
			`Git could not inspect ${cwd}: ${detail}`,
			{
				exitCode: 3,
				fix: "Check the repository and Git installation, then retry.",
			},
		);
	}
	return await realpath(path.dirname(result.stdout.trim()));
}

export async function loadConfig(cwd: string): Promise<{
	config: RunnerConfig;
	path: string | null;
	checkout: string;
}> {
	const checkout = await mainCheckout(cwd);
	const filename = path.join(checkout, ".tenet", "runner.yaml");
	if (!(await pathExists(filename))) {
		return { config: defaults(), path: null, checkout };
	}
	const tracked = await git(
		checkout,
		["ls-files", "--error-unmatch", ".tenet/runner.yaml"],
		true,
	);
	if (tracked.code === 0) {
		throw configError(filename, "tracked configuration is not allowed");
	}
	let raw: unknown;
	try {
		raw = await readYaml(filename);
	} catch (error) {
		throw configError(filename, commandErrorDetail(error));
	}
	return { config: validateConfig(raw, filename), path: filename, checkout };
}

export function validateConfig(
	value: unknown,
	filename = ".tenet/runner.yaml",
): RunnerConfig {
	const root = record(value, filename);
	rejectKeys(
		root,
		[
			"schema_version",
			"default_adapter",
			"adapters",
			"limits",
			"allow_unenforced_usd",
			"transcripts",
		],
		filename,
	);
	if (root.schema_version !== 1)
		throw configError(filename, "schema_version must be 1");
	const base = defaults();
	if (root.default_adapter !== undefined) {
		if (
			typeof root.default_adapter !== "string" ||
			!adapters.has(root.default_adapter as AdapterName)
		) {
			throw configError(
				filename,
				"default_adapter must name a supported adapter",
			);
		}
		base.default_adapter = root.default_adapter as AdapterName;
	}
	if (root.adapters !== undefined) {
		const rawAdapters = record(root.adapters, `${filename}.adapters`);
		rejectKeys(
			rawAdapters,
			["claude-code", "copilot-cli", "command"],
			`${filename}.adapters`,
		);
		for (const name of ["claude-code", "copilot-cli"] as const) {
			const raw = rawAdapters[name];
			if (raw === undefined) continue;
			const detail = record(raw, `${filename}.adapters.${name}`);
			rejectKeys(detail, ["executable"], `${filename}.adapters.${name}`);
			if (
				typeof detail.executable !== "string" ||
				detail.executable.length === 0
			) {
				throw configError(
					filename,
					`${name}.executable must be a non-empty string`,
				);
			}
			base.adapters[name] = { executable: detail.executable };
		}
		if (rawAdapters.command !== undefined) {
			const command = record(
				rawAdapters.command,
				`${filename}.adapters.command`,
			);
			rejectKeys(command, ["argv"], `${filename}.adapters.command`);
			if (
				!Array.isArray(command.argv) ||
				command.argv.length === 0 ||
				!command.argv.every(
					(item) => typeof item === "string" && item.length > 0,
				)
			) {
				throw configError(
					filename,
					"adapters.command.argv must be a non-empty string array",
				);
			}
			base.adapters.command = { argv: command.argv };
		}
	}
	if (root.limits !== undefined) {
		const limits = record(root.limits, `${filename}.limits`);
		rejectKeys(
			limits,
			["timeout_minutes", "ci_wait_minutes", "usd_per_step"],
			`${filename}.limits`,
		);
		if (limits.timeout_minutes !== undefined) {
			base.limits.timeout_minutes = integer(
				limits.timeout_minutes,
				1,
				240,
				filename,
				"timeout_minutes",
			);
		}
		if (limits.ci_wait_minutes !== undefined) {
			base.limits.ci_wait_minutes = integer(
				limits.ci_wait_minutes,
				1,
				1440,
				filename,
				"ci_wait_minutes",
			);
		}
		if (limits.usd_per_step !== undefined) {
			if (
				typeof limits.usd_per_step !== "number" ||
				!Number.isFinite(limits.usd_per_step) ||
				limits.usd_per_step <= 0
			) {
				throw configError(
					filename,
					"limits.usd_per_step must be greater than zero",
				);
			}
			base.limits.usd_per_step = limits.usd_per_step;
		}
	}
	if (root.allow_unenforced_usd !== undefined) {
		if (typeof root.allow_unenforced_usd !== "boolean") {
			throw configError(filename, "allow_unenforced_usd must be boolean");
		}
		base.allow_unenforced_usd = root.allow_unenforced_usd;
	}
	if (root.transcripts !== undefined) {
		if (root.transcripts !== "drop" && root.transcripts !== "keep") {
			throw configError(filename, "transcripts must be drop or keep");
		}
		base.transcripts = root.transcripts;
	}
	if (
		base.limits.usd_per_step !== undefined &&
		base.default_adapter === "copilot-cli" &&
		!base.allow_unenforced_usd
	) {
		throw configError(filename, "a USD cap is not enforced by copilot-cli");
	}
	return base;
}

export function defaults(): RunnerConfig {
	return {
		schema_version: 1,
		adapters: {
			"claude-code": { executable: "claude" },
			"copilot-cli": { executable: "copilot" },
		},
		limits: {
			timeout_minutes: 30,
			ci_wait_minutes: 60,
		},
		allow_unenforced_usd: false,
		transcripts: "drop",
	};
}

function record(value: unknown, label: string): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw configError(label, "expected an object");
	}
	return value as Record<string, unknown>;
}

function rejectKeys(
	value: Record<string, unknown>,
	allowed: string[],
	label: string,
): void {
	const allowedSet = new Set(allowed);
	const unknown = Object.keys(value).filter((key) => !allowedSet.has(key));
	if (unknown.length > 0) {
		throw configError(
			label,
			`unknown key${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}`,
		);
	}
}

function integer(
	value: unknown,
	minimum: number,
	maximum: number,
	file: string,
	name: string,
): number {
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < minimum ||
		value > maximum
	) {
		throw configError(
			file,
			`${name} must be an integer from ${minimum} to ${maximum}`,
		);
	}
	return value;
}
