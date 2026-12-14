import { readdir } from "node:fs/promises";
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
	core: CoreApi,
	streams: CoreStreams,
	request: RunRecord,
): Promise<void> {
	if ("transcript" in request.data) {
		throw configError("run record", "transcript is not allowed");
	}
	const work = safeSegment(request.work);
	const filename = path.join(
		streams.cwd,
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
		await core.recordRun({ ...streams, work: request.work, file: filename });
	} catch (error) {
		if (!(error instanceof CoreApiError) || error.code !== "TN-WORK-DUPLICATE")
			throw error;
	}
	const recorded = { ...request, recorded: true };
	await writeJsonAtomic(filename, recorded);
}

export async function replayUnrecordedRequests(
	core: CoreApi,
	streams: CoreStreams,
	work: string,
): Promise<number> {
	const directory = path.join(
		streams.cwd,
		".tenet",
		"runner",
		"requests",
		safeSegment(work),
	);
	let entries: string[];
	try {
		entries = await readdir(directory);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
		throw error;
	}
	let replayed = 0;
	const pending = await Promise.all(
		entries
			.filter((name) => name.endsWith(".json"))
			.map(async (entry) => {
				const filename = path.join(directory, entry);
				const persisted = await readJson<RunRecord & { recorded?: boolean }>(
					filename,
				);
				const { recorded, ...request } = persisted;
				return { filename, recorded, request };
			}),
	);
	pending.sort(
		(left, right) =>
			left.request.run_id.localeCompare(right.request.run_id) ||
			left.request.seq - right.request.seq,
	);
	for (const { filename, recorded, request } of pending) {
		if (recorded === true) continue;
		if (request.work !== work) {
			throw configError(
				filename,
				`pending run request belongs to ${request.work}, not ${work}`,
			);
		}
		await recordOnce(core, streams, request);
		replayed += 1;
	}
	const terminalRuns = new Set(
		pending
			.filter(({ request }) => request.type === "run.ended")
			.map(({ request }) => request.run_id),
	);
	const unknownUsage = {
		cost: { amount: null, unit: null, status: "unknown" },
	};
	for (const { request } of pending) {
		if (request.type !== "run.started" || terminalRuns.has(request.run_id))
			continue;
		await recordOnce(
			core,
			streams,
			endedRecord(
				request.work,
				request.run_id,
				1,
				"failed",
				unknownUsage,
				unknownUsage.cost,
				[],
			),
		);
		terminalRuns.add(request.run_id);
	}
	return replayed;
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
