import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RunnerError } from "../errors.js";
import type {
	Adapter,
	AdapterName,
	RunnerConfig,
	TestedRecord,
} from "../types.js";
import { claudeCodeAdapter } from "./claude-code.js";
import { commandAdapter } from "./command.js";
import { copilotCliAdapter } from "./copilot-cli.js";

export function configuredAdapters(
	config: RunnerConfig,
): Record<AdapterName, Adapter | null> {
	return {
		"claude-code": claudeCodeAdapter(
			config.adapters["claude-code"]?.executable ?? "claude",
		),
		"copilot-cli": copilotCliAdapter(
			config.adapters["copilot-cli"]?.executable ?? "copilot",
		),
		command: config.adapters.command
			? commandAdapter(config.adapters.command)
			: null,
	};
}

export async function selectAdapter(
	config: RunnerConfig,
	explicit: AdapterName | undefined,
	allowUntested: boolean,
): Promise<{
	name: AdapterName;
	adapter: Adapter;
	tested: boolean;
	version: string | null;
}> {
	const adapters = configuredAdapters(config);
	const selected = explicit ?? config.default_adapter;
	if (selected !== undefined) {
		const adapter = adapters[selected];
		if (!adapter || !(await adapter.installed()))
			throw missingAdapter(selected);
		const version = await adapter.version();
		const tested =
			selected === "command" ? false : await isTested(selected, version);
		if (!tested && selected !== "command" && !allowUntested) {
			throw untestedAdapter(selected, version ?? "unknown");
		}
		return { name: selected, adapter, tested, version };
	}
	for (const name of ["claude-code", "copilot-cli"] as const) {
		const adapter = adapters[name];
		if (!adapter || !(await adapter.installed())) continue;
		const version = await adapter.version();
		if (await isTested(name, version))
			return { name, adapter, tested: true, version };
	}
	throw new RunnerError(
		"TN-ENV-ADAPTER-MISSING",
		"No installed and tested named adapter is available.",
		{
			exitCode: 3,
			fix: "Pass --adapter command, qualify a named adapter, or pass --allow-untested with a named adapter.",
		},
	);
}

export async function isTested(
	adapter: Exclude<AdapterName, "command">,
	version: string | null,
): Promise<boolean> {
	if (!version) return false;
	const records = await testedRecords(adapter);
	return records.some(
		(record) =>
			record.version === version && record.platform === process.platform,
	);
}

export async function testedRecords(
	adapter: Exclude<AdapterName, "command">,
): Promise<TestedRecord[]> {
	const packageRoot = path.resolve(
		path.dirname(fileURLToPath(import.meta.url)),
		"..",
		"..",
	);
	const source = await readFile(
		path.join(packageRoot, "adapters", adapter, "tested.json"),
		"utf8",
	);
	const raw: unknown = JSON.parse(source);
	if (
		typeof raw !== "object" ||
		raw === null ||
		!("records" in raw) ||
		!Array.isArray(raw.records)
	) {
		throw new Error(`Invalid tested record for ${adapter}`);
	}
	return raw.records as TestedRecord[];
}

function missingAdapter(name: AdapterName): RunnerError {
	return new RunnerError(
		"TN-ENV-ADAPTER-MISSING",
		`Adapter ${name} is not installed or not configured.`,
		{
			exitCode: 3,
			fix: `Install the ${name} host, or configure adapters.command.argv in .tenet/runner.yaml.`,
		},
	);
}

function untestedAdapter(name: AdapterName, version: string): RunnerError {
	return new RunnerError(
		"TN-ENV-ADAPTER-UNTESTED",
		`${name} ${version} on ${process.platform} is not in the tested list.`,
		{
			exitCode: 3,
			fix: `Run tenet-runner doctor --qualify ${name} and propose the record, or pass --allow-untested.`,
		},
	);
}
