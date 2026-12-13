import path from "node:path";
import {
	type CoreApi,
	CoreApiError,
	type CoreStreams,
	runRecord,
} from "./core-api.js";
import { configError } from "./errors.js";
import { pathExists, readJson, safeSegment, writeJsonAtomic } from "./io.js";
import type { RunRecord } from "./types.js";

export async function recordOnce(
	checkout: string,
	core: CoreApi,
	streams: CoreStreams,
	request: RunRecord,
): Promise<void> {
	if ("transcript" in request.data) {
		throw configError("run record", "transcript is not allowed");
	}
	const work = safeSegment(request.work);
	const filename = path.join(
		checkout,
		".tenet",
		"runner",
		"requests",
		work,
		`${request.run_id}-${request.seq}.json`,
	);
	if (await pathExists(filename)) {
		const existing = await readJson<RunRecord & { recorded?: boolean }>(
			filename,
		);
		if (sameRecord(existing, request) && existing.recorded === true) return;
		if (!sameRecord(existing, request)) {
			throw configError(
				filename,
				"request content changed for the same retry key",
			);
		}
	} else {
		await writeJsonAtomic(filename, request, "exclusive");
	}
	try {
		// TODO(CP-0020-RECHECK): verify parameter name `file` when CP-0020's recordRun lands.
		await core.recordRun({ ...streams, file: filename });
	} catch (error) {
		if (!(error instanceof CoreApiError) || error.code !== "TN-WORK-DUPLICATE")
			throw error;
	}
	const recorded = { ...request, recorded: true };
	await writeJsonAtomic(filename, recorded);
}

export function startedRecord(
	work: string,
	runId: string,
	adapter: string,
	environment: Record<string, unknown>,
	card = "unreported",
): RunRecord {
	return runRecord(work, "runner", runId, 0, "run.started", {
		actor_chain: ["runner", adapter, card],
		environment,
	});
}

export function endedRecord(
	work: string,
	runId: string,
	seq: number,
	state: string,
	usage: unknown,
	cost: unknown,
	subruns: unknown[],
): RunRecord {
	return runRecord(work, "runner", runId, seq, "run.ended", {
		state,
		usage,
		cost,
		subrun_summaries: subruns,
	});
}

function sameRecord(
	existing: RunRecord & { recorded?: boolean },
	expected: RunRecord,
): boolean {
	const { recorded: _recorded, ...persisted } = existing;
	return canonicalJson(persisted) === canonicalJson(expected);
}

function canonicalJson(value: unknown): string {
	return JSON.stringify(sortJson(value));
}

function sortJson(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortJson);
	if (typeof value !== "object" || value === null) return value;
	const sorted: Record<string, unknown> = {};
	for (const key of Object.keys(value).sort()) {
		sorted[key] = sortJson((value as Record<string, unknown>)[key]);
	}
	return sorted;
}
