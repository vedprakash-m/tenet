import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import { configError, RunnerError } from "./errors.js";
import { pathExists, readJson, safeSegment, writeJsonAtomic } from "./io.js";
import {
	captureProcessIdentity,
	type HolderState,
	probeProcessIdentity,
	stopProcessIdentity,
} from "./process.js";
import type { AdapterName, AdapterStatus, ProcessIdentity } from "./types.js";

export type Receipt = {
	commit?: { commit: string; tree: string; paths: string[] };
	push?: { remote: string; ref: string; sha: string };
	/** The commit that holds the accepted build, and the definition it was built from. */
	build_candidate?: { commit: string; definition_digest: string; criteria_digest: string };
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
	publication_base?: string;
	worktree: string;
	adapter: AdapterName | null;
	run_id: string | null;
	phase: string;
	step: string | null;
	recovery_action: string | null;
	records_revision: string | null;
	stop_state: "none" | "stopped" | "uncertain" | "released";
	lease_id: string | null;
	move_paths?: string[];
	launch_intent?: {
		adapter: AdapterName;
		station: string | null;
		step: string;
		attempt: number;
		assignment_digest: string;
	};
	/** The definition the current build step started from. */
	launch_binding?: { definition_digest: string; criteria_digest: string };
	pending_acceptance?: {
		actor: string;
		result_file: string;
		quick: boolean;
		output_paths: string[];
		allowed_paths: string[];
		core_paths: string[];
		assignment_path?: string;
		station?: string;
		step?: string;
		attempt?: number;
		assignment_digest?: string;
		recovery_events?: string[];
		result_sha256: string;
		before_core: StoredWorkingSnapshot;
		before_result: StoredWorkingSnapshot;
		interrupted_core?: StoredWorkingSnapshot;
		commit_intent?: {
			parent: string;
			tree: string;
			paths: string[];
			snapshot: StoredWorkingSnapshot;
		};
		terminal_state: AdapterStatus;
		subruns: unknown[];
	};
	creation?: {
		fingerprint: string;
		base_head?: string;
		base?: string;
		target_work?: string;
		target_branch?: string;
		target_worktree?: string;
	};
	receipts: Receipt;
};

export type StoredWorkingSnapshot = {
	head: string;
	files: Record<string, string>;
	index: Record<string, string>;
};

async function readTransient<T>(operation: () => Promise<T>): Promise<T> {
	for (let attempt = 0; ; attempt += 1) {
		try {
			return await operation();
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EPERM" || attempt === 2) throw error;
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
	}
}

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
	return (await readReservationState(checkout, work)).reservation;
}

type ReservationRead = (filename: string) => Promise<Reservation>;

async function readReservationState(
	checkout: string,
	work: string,
	read: ReservationRead = readJson<Reservation>,
	retryDisappearance = false,
): Promise<{ observed: boolean; reservation: Reservation | null }> {
	const filename = await reservationPath(checkout, work);
	if (!(await readTransient(() => pathExists(filename)))) return { observed: false, reservation: null };
	for (let attempt = 0; ; attempt += 1) {
		try {
			return { observed: true, reservation: await readTransient(() => read(filename)) };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			if (retryDisappearance && attempt < 2) {
				await new Promise<void>((resolve) => setTimeout(resolve, 25));
				continue;
			}
			return { observed: true, reservation: null };
		}
	}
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
	creation?: Reservation["creation"],
): Promise<{
	reservation: Reservation;
	previous: Reservation | null;
	created: boolean;
}> {
	const filename = await reservationPath(checkout, work);
	return await withReservationStateLock(checkout, work, async (identity) => {
		const existing = await readExisting(filename);
		if (existing) await assertReplaceable(existing, checkout);
		const recovery =
			existing?.phase === "accepting" || existing?.phase === "accepted"
				? existing
				: null;
		const reservation: Reservation = {
			schema_version: 1,
			work,
			host: identity.host,
			boot_id: identity.boot_id,
			identity,
			host_identity: null,
			attempt: existing ? existing.attempt + 1 : attempt,
			fence: recovery?.fence ?? null,
			launched_at: new Date().toISOString(),
			expires_at: leaseExpires.toISOString(),
			branch,
			...(existing?.publication_base ? { publication_base: existing.publication_base } : {}),
			...(existing?.move_paths ? { move_paths: existing.move_paths } : {}),
			worktree,
			adapter: recovery?.adapter ?? null,
			run_id: recovery?.run_id ?? null,
			phase: recovery?.phase ?? "reserved",
			step: recovery?.step ?? null,
			recovery_action: recovery
				? "Recovering the durable result acceptance."
				: null,
			records_revision: null,
			stop_state: "none",
			lease_id: null,
			...(creation ? { creation } : {}),
			...(recovery?.launch_intent
				? { launch_intent: recovery.launch_intent }
				: {}),
			...(recovery?.launch_binding ? { launch_binding: recovery.launch_binding } : {}),
			...(recovery?.pending_acceptance
				? { pending_acceptance: recovery.pending_acceptance }
				: {}),
			receipts: existing?.receipts ?? {},
		};
		await writeJsonAtomic(
			filename,
			reservation,
			existing ? "replace" : "exclusive",
		);
		return { reservation, previous: existing, created: true };
	});
}

export async function recoverCreationReservation(
	checkout: string,
	fingerprint: string,
): Promise<Reservation | null> {
	const creationWork = `new-${fingerprint.slice(0, 16)}`;
	return await withReservationStateLock(
		checkout,
		creationWork,
		async (identity) => {
			const works = path.join(checkout, ".tenet", "runner", "works");
			let entries: string[];
			try {
				entries = await readTransient(() => readdir(works));
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
				throw error;
			}
			const matches: Array<{ filename: string; reservation: Reservation }> = [];
			for (const entry of entries.filter((name) => name.endsWith(".json"))) {
				const filename = path.join(works, entry);
				let reservation: Reservation;
				try {
					reservation = await readTransient(() => readJson<Reservation>(filename));
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
					throw error;
				}
				if (reservation.creation?.fingerprint !== fingerprint) continue;
				await assertCreationRecoverable(reservation, checkout);
				matches.push({ filename, reservation });
			}
			const final =
				matches.find(
					(match) =>
						match.reservation.creation?.target_work === match.reservation.work,
				) ??
				matches.find((match) => match.reservation.receipts.commit) ??
				matches[0];
			if (!final) return null;
			const claim = async (
				claimedIdentity: ProcessIdentity,
			): Promise<Reservation> => {
				let current: Reservation;
				try {
					current = await readTransient(() => readJson<Reservation>(final.filename));
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ENOENT") {
						throw busyClaim(final.reservation.work, "reservation-changed");
					}
					throw error;
				}
				if (current.creation?.fingerprint !== fingerprint) {
					throw busyClaim(current.work, "reservation-changed");
				}
				await assertCreationRecoverable(current, checkout);
				refuseOlderPending(current);
				current.identity = claimedIdentity;
				current.host = claimedIdentity.host;
				current.boot_id = claimedIdentity.boot_id;
				current.host_identity = null;
				current.attempt += 1;
				current.phase = "creation-recovery";
				current.recovery_action =
					"Reusing the original new-work worktree and creation intent.";
				await writeJsonAtomic(final.filename, current, "replace");
				for (const duplicate of matches) {
					if (duplicate.filename !== final.filename) {
						await rm(duplicate.filename, { force: true });
					}
				}
				return current;
			};
			return final.reservation.work === creationWork
				? await claim(identity)
				: await withReservationStateLock(
						checkout,
						final.reservation.work,
						claim,
					);
		},
	);
}

/** Runners before 0.4.2 did not save which assignment a result answers, so this version cannot check it. */
export function refuseOlderPending(reservation: Reservation): void {
	const pending = reservation.pending_acceptance;
	if (reservation.phase !== "accepting" || !pending || pending.quick || pending.assignment_path !== undefined) return;
	throw new RunnerError("TN-RUNNER-CONFIG", `${reservation.work} was interrupted while an older tenet-runner was saving its result.`, {
		exitCode: 2,
		fix: "Nothing was changed. Finish it with the runner version that started it, for example @vedprakash-m/tenet-runner@0.4.1, then use this version again.",
	});
}

async function assertCreationRecoverable(
	reservation: Reservation,
	checkout: string,
): Promise<void> {
	const holder = await probeProcessIdentity(reservation.identity, checkout);
	const host = reservation.host_identity
		? await probeProcessIdentity(reservation.host_identity, checkout)
		: "absent";
	if (
		reservation.stop_state === "uncertain" ||
		(holder !== "absent" && holder !== "reused") ||
		(host !== "absent" && host !== "reused")
	) {
		throw busyClaim(
			reservation.work,
			`coordinator-${holder}; host-${host}; stop-${reservation.stop_state}`,
		);
	}
}

export async function activeReservationLogPaths(
	checkout: string,
): Promise<Set<string>> {
	const works = path.join(checkout, ".tenet", "runner", "works");
	let entries: string[];
	try {
		entries = await readTransient(() => readdir(works));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Set();
		throw error;
	}
	const protectedPaths = new Set<string>();
	for (const entry of entries) {
		if (!entry.endsWith(".json")) continue;
		let reservation: Reservation;
		try {
			reservation = await readTransient(() => readJson<Reservation>(path.join(works, entry)));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw error;
		}
		const coordinator = await probeProcessIdentity(
			reservation.identity,
			checkout,
		);
		const host = reservation.host_identity
			? await probeProcessIdentity(reservation.host_identity, checkout)
			: "absent";
		if (!reservationIsReplaceable(reservation, coordinator, host)) {
			protectedPaths.add(
				path.resolve(
					checkout,
					".tenet",
					"runs",
					safeSegment(reservation.work),
					"logs",
				),
			);
		}
	}
	return protectedPaths;
}

type StateClaim = {
	work: string;
	identity: ProcessIdentity;
	claim_id: string;
	ticket: number | null;
};

export async function withReservationStateLock<T>(
	checkout: string,
	work: string,
	/** `track` keeps the claim standing for as long as that child lives, even after this process has died. */
	operation: (identity: ProcessIdentity, track: (pid: number) => () => void) => Promise<T>,
	/** `claims` puts the claim files elsewhere; `waitMs` waits that long for a live holder instead of refusing. */
	options: { claims?: string; waitMs?: number } = {},
): Promise<T> {
	const identity = await captureProcessIdentity(
		process.pid,
		process.argv[1] ?? "tenet-runner",
		checkout,
		false,
		false,
	);
	const claims =
		options.claims ?? path.join(checkout, ".tenet", "runner", "state-claims");
	const claimId = randomUUID();
	const choosing = path.join(claims, `${claimId}.choosing.json`);
	const claimPath = path.join(claims, `${claimId}.json`);
	const base: StateClaim = {
		work,
		identity,
		claim_id: claimId,
		ticket: null,
	};
	await writeJsonAtomic(choosing, base, "exclusive");
	try {
		const active = await cleanStateClaims(claims, checkout);
		const ticket =
			Math.max(
				0,
				...active
					.filter(
						(claim) =>
							conflictingClaim(claim.work, work) && claim.ticket !== null,
					)
					.map((claim) => claim.ticket ?? 0),
			) + 1;
		const mine: StateClaim = { ...base, ticket };
		await writeJsonAtomic(claimPath, mine, "exclusive");
		await rm(choosing, { force: true });
		const deadline = Date.now() + (options.waitMs ?? 30_000);
		while (true) {
			const stable = await cleanStateClaims(claims, checkout);
			const choosingActive = stable.some(
				(claim) => conflictingClaim(claim.work, work) && claim.ticket === null,
			);
			if (choosingActive) {
				if (Date.now() >= deadline) throw busyClaim(work, "choosing");
				await new Promise((resolve) => setTimeout(resolve, 25));
				continue;
			}
			const winner = stable
				.filter(
					(claim) =>
						conflictingClaim(claim.work, work) && claim.ticket !== null,
				)
				.sort(
					(left, right) =>
						(left.ticket ?? 0) - (right.ticket ?? 0) ||
						left.claim_id.localeCompare(right.claim_id),
				)[0];
			if (winner?.claim_id !== claimId) {
				if (options.waitMs === undefined || Date.now() >= deadline)
					throw busyClaim(work, "active");
				await new Promise((resolve) => setTimeout(resolve, 100));
				continue;
			}
			return await operation(identity, (pid) =>
				trackChild(path.join(claims, `${claimId}.${pid}.child`), pid, checkout),
			);
		}
	} finally {
		await rm(choosing, { force: true });
		await rm(claimPath, { force: true });
	}
}

/** Records a child of the claimant: its number at once, its full identity as soon as it has been read. */
function trackChild(filename: string, pid: number, checkout: string): () => void {
	writeFileSync(filename, JSON.stringify({ pid }));
	let gone = false;
	void captureProcessIdentity(pid, "git", checkout, true, true)
		.then((identity) => {
			if (!gone && !identity.started_at.startsWith("absent:"))
				writeFileSync(filename, JSON.stringify({ pid, identity }));
		})
		.catch(() => undefined); // The number alone still holds the claim.
	return () => {
		gone = true;
		rmSync(filename, { force: true });
	};
}

async function childAlive(filename: string, checkout: string): Promise<boolean> {
	let child: { pid: number; identity?: ProcessIdentity };
	try {
		child = await readTransient(() => readJson<typeof child>(filename));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		if (error instanceof SyntaxError) return true; // Still being written.
		throw error;
	}
	if (child.identity) {
		const state = await probeProcessIdentity(child.identity, checkout);
		return state !== "absent" && state !== "reused";
	}
	// On Linux and macOS a tracked child leads a group, which outlives it while anything it started runs.
	return [child.pid, ...(process.platform === "win32" ? [] : [-child.pid])].some((target) => {
		try {
			process.kill(target, 0);
			return true;
		} catch (error) {
			return (error as NodeJS.ErrnoException).code !== "ESRCH";
		}
	});
}

function conflictingClaim(left: string, right: string): boolean {
	return left === right;
}

export async function cleanStateClaims(
	claims: string,
	checkout: string,
	readClaim: (filename: string) => Promise<StateClaim> = readJson<StateClaim>,
): Promise<StateClaim[]> {
	let entries: string[];
	try {
		entries = await readTransient(() => readdir(claims));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	const active: StateClaim[] = [];
	for (const entry of entries.filter(
		(name) => name.endsWith(".json") && !name.endsWith(".tmp"),
	)) {
		const filename = path.join(claims, entry);
		let claim: StateClaim | null = null;
		try {
			claim = await readTransient(() => readClaim(filename));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		if (!claim) continue;
		const holder = await probeProcessIdentity(claim.identity, checkout);
		if (holder === "absent" || holder === "reused") {
			const children = entries
				.filter((name) => name.startsWith(`${claim.claim_id}.`) && name.endsWith(".child"))
				.map((name) => path.join(claims, name));
			const alive = await Promise.all(children.map((child) => childAlive(child, checkout)));
			if (!alive.includes(true)) {
				for (const stale of [...children, filename]) await rm(stale, { force: true });
				continue;
			}
		}
		active.push(claim);
	}
	return active;
}

function busyClaim(work: string, state: string): RunnerError {
	return new RunnerError(
		"TN-RUNNER-BUSY",
		`${work} has another active runner state claimant (${state}).`,
		{
			exitCode: 4,
			fix: "Wait for the active runner state operation to finish and retry.",
		},
	);
}

/*
 * Each claim filename is unique, so removing a stale claim cannot unlink a
 * newer claimant. The ticket and identity checks provide a deterministic
 * winner while claimants that cannot enter refuse instead of waiting behind it.
 */
function reservationIsReplaceable(
	reservation: Reservation,
	coordinator: HolderState,
	host: HolderState,
): boolean {
	if (reservation.stop_state === "uncertain") return false;
	const confirmed =
		(coordinator === "absent" || coordinator === "reused") &&
		(host === "absent" || host === "reused");
	if (
		reservation.stop_state === "stopped" ||
		reservation.stop_state === "released"
	)
		return confirmed;
	return confirmed && Date.parse(reservation.expires_at) <= Date.now();
}

export async function assertReservationReplaceable(
	checkout: string,
	work: string,
	probe: typeof probeProcessIdentity = probeProcessIdentity,
): Promise<void> {
	const existing = await readReservation(checkout, work);
	if (existing) await assertReplaceable(existing, checkout, probe);
}

export async function stopReservation(
	checkout: string,
	work: string,
	releaseUncertain = false,
	options: { read?: ReservationRead } = {},
): Promise<{
	stopped: boolean;
	confirmed: boolean;
	kept_files: string[];
	stop_state: string;
}> {
	return await withReservationStateLock(
		checkout,
		work,
		async () => await stopReservationUnlocked(checkout, work, releaseUncertain, options),
	);
}

async function stopReservationUnlocked(
	checkout: string,
	work: string,
	releaseUncertain: boolean,
	options: { read?: ReservationRead },
): Promise<{
	stopped: boolean;
	confirmed: boolean;
	kept_files: string[];
	stop_state: string;
}> {
	const { observed, reservation } = await readReservationState(checkout, work, options.read, true);
	if (!reservation) {
		if (observed) {
			throw new RunnerError("TN-RUNNER-BUSY", `${work}'s reservation disappeared while stop was reading it.`, {
				exitCode: 4,
				fix: `Run tenet-runner stop ${work} again; confirm the old host is gone before replacement.`,
			});
		}
		return { stopped: true, confirmed: true, kept_files: [], stop_state: "stopped" };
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
				? reservation.identity.pid === process.pid ||
					(await stopProcessIdentity(reservation.identity, checkout))
				: false;
	const hostIdentity = reservation.host_identity ?? null;
	const hostState = hostIdentity
		? await probeProcessIdentity(hostIdentity, checkout)
		: null;
	const hostConfirmed =
		(hostState === null && reservation.stop_state !== "uncertain") ||
		((hostState === "absent" || hostState === "reused") &&
			reservation.host_identity !== null) ||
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
	if (!(await readTransient(() => pathExists(filename)))) return null;
	try {
		return await readTransient(() => readJson<Reservation>(filename));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

function busy(
	work: string,
	reservation: Reservation,
	holder: HolderState | string,
): RunnerError {
	return new RunnerError(
		"TN-RUNNER-BUSY",
		`${work} is held by attempt ${reservation.attempt} on ${reservation.host} (${holder}) until ${reservation.expires_at}.` +
			(typeof holder === "string" && holder.includes("host-ambiguous")
				? " A process query failed or a child could have been missed."
				: ""),
		{
			exitCode: 4,
			fix: `Wait, run tenet-runner stop ${work}, or confirm the old process is gone with stop --release-uncertain.`,
		},
	);
}

async function assertReplaceable(
	existing: Reservation,
	checkout: string,
	probe: typeof probeProcessIdentity = probeProcessIdentity,
): Promise<void> {
	if (existing.stop_state === "uncertain") {
		throw busy(existing.work, existing, "stop-uncertain");
	}
	const hostIdentity = existing.host_identity ?? null;
	let host = hostIdentity
		? await probe(hostIdentity, checkout)
		: "absent";
	const coordinator = await probe(existing.identity, checkout);
	const currentProcess = coordinator === "live" && existing.identity.pid === process.pid;
	const coordinatorConfirmed = coordinator === "absent" || coordinator === "reused" || currentProcess;
	const finished = ["accepted", "waiting-ci", "waiting-human", "reached", "failed", "stopped"].includes(existing.phase);
	if (hostIdentity && host === "live" && coordinatorConfirmed && finished &&
		(existing.stop_state === "stopped" || existing.stop_state === "released")) {
		const deadline = Date.now() + 10_000;
		while (host === "live" && Date.now() < deadline) {
			await new Promise<void>((resolve) => setTimeout(resolve, 250));
			host = await probe(hostIdentity, checkout);
		}
	}
	const confirmed =
		(coordinator === "absent" || coordinator === "reused") &&
		(host === "absent" || host === "reused");
	if (
		existing.stop_state !== "stopped" &&
		existing.stop_state !== "released" &&
		(existing.phase === "running" || existing.phase === "done")
	) {
		throw busy(
			existing.work,
			existing,
			`host reconciliation required (coordinator-${coordinator}; host-${host})`,
		);
	}
	if (
		(existing.phase === "accepting" || existing.phase === "accepted") &&
		confirmed
	)
		return;
	if (existing.stop_state === "stopped" || existing.stop_state === "released") {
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
