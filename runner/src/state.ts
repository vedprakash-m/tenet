import path from "node:path";
import { configError, RunnerError } from "./errors.js";
import { pathExists, readJson, safeSegment, writeJsonAtomic } from "./io.js";
import {
	captureProcessIdentity,
	type HolderState,
	probeProcessIdentity,
	stopProcessIdentity,
} from "./process.js";
import type { AdapterName, ProcessIdentity } from "./types.js";

export type Receipt = {
	commit?: { commit: string; tree: string; paths: string[] };
	push?: { remote: string; ref: string; sha: string };
	pull_request?: { number: number; head: string; base: string };
	transcript?: { path: string; sha256: string };
};

export type Reservation = {
	schema_version: 1;
	work: string;
	host: string;
	boot_id: string;
	identity: ProcessIdentity;
	host_identity?: ProcessIdentity | null;
	attempt: number;
	fence: string | null;
	launched_at: string;
	expires_at: string;
	branch: string | null;
	worktree: string;
	adapter: AdapterName | null;
	run_id: string | null;
	phase: string;
	step: string | null;
	recovery_action: string | null;
	records_revision: string | null;
	stop_state: "none" | "stopped" | "uncertain" | "released";
	lease_id: string | null;
	launch_intent?: {
		adapter: AdapterName;
		station: string | null;
		step: string;
		attempt: number;
		assignment_digest: string;
	};
	receipts: Receipt;
};

export async function reservationPath(
	checkout: string,
	work: string,
): Promise<string> {
	return path.join(
		checkout,
		".tenet",
		"runner",
		"works",
		`${safeSegment(work)}.json`,
	);
}

export async function readReservation(
	checkout: string,
	work: string,
): Promise<Reservation | null> {
	const filename = await reservationPath(checkout, work);
	if (!(await pathExists(filename))) return null;
	return await readJson<Reservation>(filename);
}

export async function saveReservation(
	checkout: string,
	reservation: Reservation,
): Promise<void> {
	await writeJsonAtomic(
		await reservationPath(checkout, reservation.work),
		reservation,
	);
}

export async function reserve(
	checkout: string,
	work: string,
	worktree: string,
	branch: string | null,
	leaseExpires: Date,
	attempt = 1,
): Promise<{ reservation: Reservation; created: boolean }> {
	const filename = await reservationPath(checkout, work);
	const existing = await readExisting(filename);
	if (existing) await assertReplaceable(existing, checkout);
	const identity = await captureProcessIdentity(
		process.pid,
		process.argv[1] ?? "tenet-runner",
		checkout,
	);
	const reservation: Reservation = {
		schema_version: 1,
		work,
		host: identity.host,
		boot_id: identity.boot_id,
		identity,
		host_identity: null,
		attempt: existing ? existing.attempt + 1 : attempt,
		fence: null,
		launched_at: new Date().toISOString(),
		expires_at: leaseExpires.toISOString(),
		branch,
		worktree,
		adapter: null,
		run_id: null,
		phase: "reserved",
		step: null,
		recovery_action: null,
		records_revision: null,
		stop_state: "none",
		lease_id: null,
		receipts: existing?.receipts ?? {},
	};
	await writeJsonAtomic(filename, reservation);
	return { reservation, created: true };
}

export async function assertReservationReplaceable(
	checkout: string,
	work: string,
): Promise<void> {
	const existing = await readReservation(checkout, work);
	if (existing) await assertReplaceable(existing, checkout);
}

export async function stopReservation(
	checkout: string,
	work: string,
	releaseUncertain = false,
): Promise<{
	stopped: boolean;
	confirmed: boolean;
	kept_files: string[];
	stop_state: string;
}> {
	const reservation = await readReservation(checkout, work);
	if (!reservation) {
		return {
			stopped: true,
			confirmed: true,
			kept_files: [],
			stop_state: "stopped",
		};
	}
	if (releaseUncertain && reservation.stop_state === "uncertain") {
		reservation.stop_state = "released";
		reservation.recovery_action = "Person confirmed the prior process is gone.";
		await saveReservation(checkout, reservation);
		return {
			stopped: true,
			confirmed: true,
			kept_files: [reservation.worktree],
			stop_state: "released",
		};
	}
	const state = await probeProcessIdentity(reservation.identity, checkout);
	const coordinatorConfirmed =
		state === "absent" || state === "reused"
			? true
			: state === "live"
				? await stopProcessIdentity(reservation.identity, checkout)
				: false;
	const hostIdentity = reservation.host_identity ?? null;
	const hostState = hostIdentity
		? await probeProcessIdentity(hostIdentity, checkout)
		: null;
	const hostConfirmed =
		hostState === null ||
		hostState === "absent" ||
		hostState === "reused" ||
		(hostIdentity !== null &&
			hostState === "live" &&
			(await stopProcessIdentity(hostIdentity, checkout)));
	const confirmed = coordinatorConfirmed && hostConfirmed;
	reservation.stop_state = confirmed ? "stopped" : "uncertain";
	reservation.phase = "stopped";
	reservation.recovery_action = confirmed
		? "Files kept; the attempt may be restarted."
		: "A person must confirm the old process is gone.";
	await saveReservation(checkout, reservation);
	return {
		stopped: true,
		confirmed,
		kept_files: [reservation.worktree],
		stop_state: reservation.stop_state,
	};
}

export async function statusReservation(
	checkout: string,
	work: string,
): Promise<Record<string, unknown>> {
	const reservation = await readReservation(checkout, work);
	if (!reservation) {
		return {
			work,
			phase: "not-running",
			attempt: null,
			step: null,
			recovery_action: "No local reservation exists.",
			lease: null,
			stop_state: "none",
		};
	}
	const holder_state = await probeProcessIdentity(
		reservation.identity,
		checkout,
	);
	const host_state = reservation.host_identity
		? await probeProcessIdentity(reservation.host_identity, checkout)
		: null;
	return {
		work: reservation.work,
		phase: reservation.phase,
		attempt: reservation.attempt,
		step: reservation.step,
		recovery_action: reservation.recovery_action,
		lease: reservation.lease_id
			? {
					id: reservation.lease_id,
					fence: reservation.fence,
					expires: reservation.expires_at,
				}
			: null,
		stop_state: reservation.stop_state,
		holder_state,
		host_state,
		worktree: reservation.worktree,
	};
}

async function readExisting(filename: string): Promise<Reservation | null> {
	return (await pathExists(filename))
		? await readJson<Reservation>(filename)
		: null;
}

function busy(
	work: string,
	reservation: Reservation,
	holder: HolderState | string,
): RunnerError {
	return new RunnerError(
		"TN-RUNNER-BUSY",
		`${work} is held by attempt ${reservation.attempt} on ${reservation.host} (${holder}) until ${reservation.expires_at}.`,
		{
			exitCode: 4,
			fix: `Wait, run tenet-runner stop ${work}, or confirm the old process is gone with stop --release-uncertain.`,
		},
	);
}

async function assertReplaceable(
	existing: Reservation,
	checkout: string,
): Promise<void> {
	if (existing.stop_state === "uncertain") {
		throw busy(existing.work, existing, "stop-uncertain");
	}
	const hostIdentity = existing.host_identity ?? null;
	const host = hostIdentity
		? await probeProcessIdentity(hostIdentity, checkout)
		: "absent";
	const coordinator = await probeProcessIdentity(existing.identity, checkout);
	if (
		existing.stop_state === "stopped" ||
		existing.stop_state === "released"
	) {
		const currentProcess = coordinator === "live" &&
			existing.identity.pid === process.pid;
		const coordinatorConfirmed =
			coordinator === "absent" ||
			coordinator === "reused" ||
			currentProcess;
		const hostConfirmed = host === "absent" || host === "reused";
		if (!coordinatorConfirmed || !hostConfirmed) {
			throw busy(
				existing.work,
				existing,
				`coordinator-${coordinator}; host-${host}`,
			);
		}
		return;
	}
	const confirmed =
		(coordinator === "absent" || coordinator === "reused") &&
		(host === "absent" || host === "reused");
	const expired = Date.parse(existing.expires_at) <= Date.now();
	if (!confirmed || !expired) {
		throw busy(
			existing.work,
			existing,
			`coordinator-${coordinator}; host-${host}`,
		);
	}
}

export function validateReservation(
	reservation: Reservation,
	expectedWork: string,
	cwd: string,
): void {
	if (reservation.work !== expectedWork) {
		throw configError(
			path.join(cwd, ".tenet", "runner"),
			"reservation work mismatch",
		);
	}
	if (!path.isAbsolute(reservation.worktree)) {
		throw configError(
			path.join(cwd, ".tenet", "runner"),
			"reservation worktree must be absolute",
		);
	}
}
