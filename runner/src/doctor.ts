import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { claudeVersionOutput } from "./adapters/claude-code.js";
import { copilotVersionOutput } from "./adapters/copilot-cli.js";
import { configuredAdapters, isTested } from "./adapters/index.js";
import { RunnerError } from "./errors.js";
import { safeSegment, writeJsonAtomic } from "./io.js";
import type {
	Adapter,
	AdapterName,
	QualificationRecord,
	RunnerConfig,
} from "./types.js";

export type DoctorAdapter = {
	name: AdapterName;
	version: string | null;
	platform: NodeJS.Platform;
	tested: boolean;
	qualification: "tested" | "candidate" | "none" | "missing";
	capabilities: Adapter["capabilities"] extends () => infer T ? T : never;
};

export async function doctor(
	checkout: string,
	config: RunnerConfig,
	qualify?: AdapterName,
): Promise<{
	adapters: DoctorAdapter[];
	bots_hint: string;
}> {
	if (qualify === "command") {
		throw new RunnerError(
			"TN-ENV-ADAPTER-UNTESTED",
			"The command adapter has no qualification record.",
			{
				exitCode: 3,
				fix: "Name claude-code or copilot-cli for --qualify; command remains development-only.",
			},
		);
	}
	const adapters = configuredAdapters(config);
	const rows: DoctorAdapter[] = [];
	for (const name of ["claude-code", "copilot-cli", "command"] as const) {
		const adapter = adapters[name];
		if (!adapter || !(await adapter.installed())) {
			rows.push({
				name,
				version: null,
				platform: process.platform,
				tested: false,
				qualification: "missing",
				capabilities: adapter?.capabilities() ?? {
					headless: "none",
					structured_output: "none",
					usage: "none",
					cost: "none",
					path_restriction: "none",
					network_restriction: "none",
					tool_isolation: "none",
					cancel: "none",
				},
			});
			continue;
		}
		const version = await adapter.version();
		const tested = name === "command" ? false : await isTested(name, version);
		rows.push({
			name,
			version,
			platform: process.platform,
			tested,
			qualification:
				name === "command" ? "none" : tested ? "tested" : "missing",
			capabilities: adapter.capabilities(),
		});
	}
	if (qualify) {
		await qualifyNamed(checkout, config, qualify, adapters[qualify]);
		const row = rows.find((item) => item.name === qualify);
		if (row) row.qualification = "candidate";
	}
	return {
		adapters: rows,
		bots_hint:
			"Open runner pull requests with a bots[] identity so the Owner can approve them independently.",
	};
}

async function qualifyNamed(
	checkout: string,
	config: RunnerConfig,
	name: Exclude<AdapterName, "command">,
	adapter: Adapter | null,
): Promise<void> {
	if (!adapter) throw new Error(`${name} adapter is unavailable`);
	if (!(await adapter.installed())) {
		throw new RunnerError(
			"TN-ENV-ADAPTER-MISSING",
			`Adapter ${name} is not installed or not configured.`,
			{
				exitCode: 3,
				fix: `Install the ${name} host or configure adapters.${name}.executable.`,
			},
		);
	}
	const executable =
		config.adapters[name]?.executable ??
		(name === "claude-code" ? "claude" : "copilot");
	const raw =
		name === "claude-code"
			? await claudeVersionOutput(executable, checkout)
			: await copilotVersionOutput(executable, checkout);
	if (!raw.version) {
		throw new RunnerError(
			"TN-ENV-ADAPTER-UNTESTED",
			`${name} did not report a MAJOR.MINOR.PATCH version.`,
			{
				exitCode: 3,
				fix: "Install a version with stable --version output and retry.",
			},
		);
	}
	const scratch = path.join(
		checkout,
		".tenet",
		"runner",
		"qualify",
		`scratch-${safeSegment(`${raw.version}-${process.platform}`)}`,
	);
	await mkdir(scratch, { recursive: true });
	const card = path.join(scratch, "card.md");
	const skill = path.join(scratch, "skill.md");
	const assignment = path.join(scratch, "assignment.json");
	await Promise.all([
		writeFile(
			card,
			"Return structured JSON with no repository changes.\n",
			"utf8",
		),
		writeFile(skill, "Reply with the qualification result only.\n", "utf8"),
		writeFile(
			assignment,
			`${JSON.stringify(
				{
					schema_version: 1,
					work: "qualification",
					step: "doctor",
					attempt: 1,
					allowed_paths: [],
				},
				null,
				2,
			)}\n`,
			"utf8",
		),
	]);
	const launched = await adapter.start({
		attempt: 1,
		workdir: scratch,
		card,
		skill,
		assignment_path: assignment,
		timeout_minutes: config.limits.timeout_minutes,
		...(config.limits.usd_per_step !== undefined
			? { max_budget_usd: config.limits.usd_per_step }
			: {}),
		keep_transcript: false,
		log_path: path.join(scratch, "qualification.log"),
	});
	const timeout = Date.now() + config.limits.timeout_minutes * 60_000;
	let checks = [{ name: "host starts", ok: true }];
	while (Date.now() < timeout) {
		const status = await adapter.status(launched.run_id);
		if (status.state !== "running") {
			if (status.state === "done") await adapter.result(launched.run_id);
			checks = [
				...checks,
				{
					name: "host exits without an infrastructure error",
					ok: status.state === "done",
				},
				{ name: "structured output is parseable", ok: status.state === "done" },
				{ name: "terminal usage is available", ok: status.usage !== undefined },
			];
			break;
		}
		await new Promise((resolve) => setTimeout(resolve, 1_000));
	}
	if (checks.length === 1) {
		const confirmed = await adapter.cancel(launched.run_id);
		if (confirmed) await adapter.status(launched.run_id);
		checks.push({ name: "qualification completed before timeout", ok: false });
	}
	const record: QualificationRecord = {
		adapter: name,
		version: raw.version,
		platform: process.platform,
		ran_at: new Date().toISOString(),
		checks,
		capabilities: adapter.capabilities(),
		host_version_output_digest: `sha256:${createHash("sha256")
			.update(raw.digest_source, "utf8")
			.digest("hex")}`,
	};
	await writeJsonAtomic(
		path.join(
			checkout,
			".tenet",
			"runner",
			"qualify",
			`${name}-${record.version}-${record.platform}.json`,
		),
		record,
	);
}
