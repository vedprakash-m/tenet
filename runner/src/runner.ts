import { createHash, randomUUID } from "node:crypto";
import {
	appendFile,
	lstat,
	mkdir,
	readFile,
	readdir,
	readlink,
	realpath,
	rm,
	stat,
	unlink,
} from "node:fs/promises";
import path from "node:path";
import { jcs, readYaml, sha256 } from "@vedprakash-m/tenet";
import { selectAdapter } from "./adapters/index.js";
import { loadConfig } from "./config.js";
import { type CoreApi, type CoreStreams, loadCoreApi } from "./core-api.js";
import {
	asRunnerError,
	commandErrorDetail,
	configError,
	HostLaunchStoppedError,
	RunnerError,
	UncertainHostStopError,
} from "./errors.js";
import {
	commandForge,
	type Forge,
	type PullRequestReceipt,
} from "./forge.js";
import { indexSnapshot } from "./git-snapshot.js";
import {
	inside,
	isMissingPath,
	pathExists,
	safeSegment,
	writeJsonAtomic,
} from "./io.js";
import {
	endedRecord,
	recordOnce,
	replayUnrecordedRequests,
	startedRecord,
} from "./run-records.js";
import {
	activeReservationLogPaths,
	assertReservationReplaceable,
	type Reservation,
	readReservation,
	refuseOlderPending,
	recoverCreationReservation,
	reserve,
	reservationPath,
	type StoredWorkingSnapshot,
	saveReservation,
	statusReservation,
	stopReservation,
	withReservationStateLock,
} from "./state.js";
import { git, githubCliEnvironmentError, runTool } from "./tools.js";
import type {
	AdapterOutput,
	Adapter,
	AdapterName,
	AdapterStart,
	AdapterStatus,
	AssignResult,
	RunnerConfig,
	StartResult,
	Usage,
	WorkNextResult,
	WorkStartResult,
} from "./types.js";
import {
	ensureWorktree,
	moveWorktree,
	newWorktree,
	parseOutputReceipt,
	pruneLogs,
	registeredWorktree,
	resolveBranch,
	resultPath,
} from "./worktrees.js";

export type StartOptions = {
	cwd: string;
	stdin?: NodeJS.ReadableStream;
	stdout?: NodeJS.WritableStream;
	now?: () => Date;
	works?: string[];
	adapter?: AdapterName;
	base?: string;
	until?: "approval" | "pull-request" | "done";
	waitMinutes?: number;
	parallel?: number;
	allowUntested?: boolean;
	keepTranscripts?: boolean;
	beforeHostStart?: () => Promise<void>;
	beforeHostPoll?: () => Promise<void>;
	onError?: (error: RunnerError) => void;
	newWork?: {
		title: string;
		type: string;
		workType: string;
		lane?: "quick" | "careful" | "deep";
		base?: string;
	};
	core?: CoreApi;
	forge?: Forge;
};

export async function start(options: StartOptions): Promise<StartResult> {
	const cwd = path.resolve(options.cwd);
	const loaded = await loadConfig(cwd);
	const core = options.core ?? (await loadCoreApi());
	const config = withCliOptions(loaded.config, options);
	await pruneLogs(
		loaded.checkout,
		await activeReservationLogPaths(loaded.checkout),
	);
	const requested = options.newWork ? [options.newWork.title] : (options.works ?? []);
	if (requested.length === 0) {
		throw new RunnerError(
			"TN-USAGE-WORK",
			"Name at least one work item, or use --new.",
			{
				exitCode: 2,
				fix: "Run tenet-runner start <work>... or start --new with its required fields.",
			},
		);
	}
	const requestedAdapter = options.adapter ?? config.default_adapter;
	if (
		config.limits.usd_per_step !== undefined &&
		requestedAdapter !== undefined &&
		requestedAdapter !== "claude-code" &&
		!config.allow_unenforced_usd
	) {
		throw configError(
			loaded.path ?? ".tenet/runner.yaml",
			`a USD cap is not enforced by ${requestedAdapter}`,
		);
	}
	const selected = await selectAdapter(
		config,
		options.adapter,
		options.allowUntested ?? false,
	);
	if (
		config.limits.usd_per_step !== undefined &&
		selected.name !== "claude-code" &&
		!config.allow_unenforced_usd
	) {
		throw configError(
			loaded.path ?? ".tenet/runner.yaml",
			`a USD cap is not enforced by ${selected.name}`,
		);
	}
	const results = await pool(requested, options.parallel ?? 1, async (work) => {
		try {
			if (options.newWork) {
				return await startNew({
					...options,
					worktreeRoot: loaded.checkout,
					core,
					config,
					selected: selected.adapter,
					selectedName: selected.name,
					selectedTested: selected.tested,
					selectedVersion: selected.version,
					forge: options.forge ?? commandForge,
				});
			}
			return await startExisting(work, {
				...options,
				checkout: loaded.checkout,
				core,
				config,
				selected: selected.adapter,
				selectedName: selected.name,
				selectedTested: selected.tested,
				selectedVersion: selected.version,
				forge: options.forge ?? commandForge,
			});
		} catch (error) {
			const finding = asRunnerError(error);
			options.onError?.(finding);
			return {
				work,
				state: "refused" as const,
				attempt: 0,
				code: finding.code,
			};
		}
	});
	return { works: results };
}

type StartContext = StartOptions & {
	checkout: string;
	core: CoreApi;
	config: RunnerConfig;
	selected: Adapter;
	selectedName: AdapterName;
	selectedTested: boolean;
	selectedVersion: string | null;
	forge: Forge;
};

async function startExisting(
	work: string,
	context: StartContext,
): Promise<WorkStartResult> {
	const quick = /^pr-[1-9]\d*$/.test(work);
	const branch = await resolveBranch(context.checkout, work, context.forge);
	await assertReservationReplaceable(context.checkout, work);
	const worktree = await ensureWorktree(context.checkout, work, branch);
	if (worktree.waiting) {
		if (worktree.waiting.code === "TN-RUNNER-BUSY") {
			const owned = path.join(context.checkout, ".tenet", "runs", safeSegment(work), "worktree");
			const wrongOwned = path.resolve(worktree.path) === path.resolve(owned);
			context.onError?.(new RunnerError("TN-RUNNER-BUSY", wrongOwned
				? `The runner worktree for ${work} holds another branch.`
				: `${branch} is already checked out at ${worktree.path}.`, {
				exitCode: 4,
				fix: wrongOwned
					? "Inspect the runner worktree and restore its expected branch before retrying."
					: "Commit the packet and switch the other checkout away from the work branch, then retry.",
			}));
		} else if (worktree.waiting.code === "TN-USAGE-WORK") {
			context.onError?.(new RunnerError("TN-USAGE-WORK", `The packet for ${work} is not committed on ${branch}.`, {
				exitCode: 2,
				fix: `Commit the packet on ${branch}, push it, and retry.`,
			}));
		}
		return worktree.waiting;
	}
	const prior = quick ? null : await readReservation(context.checkout, work);
	if (prior) refuseOlderPending(prior);
	const baseChoice = context.base ?? prior?.publication_base ?? prior?.creation?.base;
	// Recovery publishes at once and an explicit base must exist; otherwise only agent work needs a base (see drive).
	const needsBase = context.base !== undefined || prior?.phase === "accepting" || prior?.phase === "accepted";
	const publicationBase = quick ? undefined : await resolvePublicationBase(context.checkout, baseChoice).catch((error: unknown) => {
		if (!needsBase && error instanceof RunnerError && error.code === "TN-USAGE-WORK") return undefined;
		throw error;
	});
	const leaseExpiry = new Date(
		(context.now?.() ?? new Date()).getTime() + 30 * 60_000,
	);
	const { reservation, previous } = await reserve(
		context.checkout,
		work,
		worktree.path,
		branch,
		leaseExpiry,
	);
	if (publicationBase) reservation.publication_base = publicationBase;
	const streams = coreStreams(context, worktree.path);
	let leased = false;
	let recoveredAcceptance = previous?.phase === "accepted";
	const takeLease = async (): Promise<string[]> => {
		if (quick) return [];
		const lease = await context.core.workLease({
			...streams,
			work,
			minutes: 30,
		});
		applyReservationLease(reservation, lease.lease);
		leased = true;
		return lease.events;
	};
	try {
		return await driveWithLease(work, reservation, context, async () => {
			const recoverablePending =
			(previous?.phase === "accepting" || previous?.phase === "accepted") &&
			previous.pending_acceptance !== undefined
				? previous.pending_acceptance
				: undefined;
		if (
			previous &&
			(previous.phase === "accepting" || previous.phase === "accepted")
		) {
			reservation.fence = previous.fence;
		}
		if (previous && recoverablePending) {
			recoveredAcceptance = true;
			const recoveryEvents = await takeLease();
			recoverablePending.recovery_events = [...new Set([...(recoverablePending.recovery_events ?? []), ...recoveryEvents])];
			reservation.adapter = previous.adapter;
			reservation.run_id = previous.run_id;
			reservation.step = previous.step;
			reservation.pending_acceptance = recoverablePending;
			reservation.phase = previous.phase;
			reservation.recovery_action = "Recovering the durable result acceptance.";
			if (previous.launch_intent)
				reservation.launch_intent = previous.launch_intent;
			await saveReservation(context.checkout, reservation);
			const recordPendingTerminal = async (state: AdapterStatus) => {
				const runId = reservation.run_id;
				if (!runId)
					throw configError(
						`${work}.reservation`,
						"missing pending acceptance run id",
					);
				await recordOnce(
					context.core,
					streams,
					terminalEndRecord(work, runId, state, recoverablePending.subruns),
				);
			};
			if (previous.phase === "accepting") {
				await completeAcceptedResult(
					work,
					reservation,
					context,
					recordPendingTerminal,
				);
			} else {
				await recordPendingTerminal(recoverablePending.terminal_state);
				delete reservation.pending_acceptance;
				await saveReservation(context.checkout, reservation);
			}
		}
		if (previous?.phase === "accepted" && !leased) await takeLease();
		await recoverAcceptedPublication(
			context.checkout,
			reservation,
			previous,
			context.forge,
		);
		if (!leased) await takeLease();
		if (quick) {
			reservation.phase = "local-quick";
		} else if (!recoveredAcceptance) {
			reservation.phase = "leased";
		}
		await saveReservation(context.checkout, reservation);
		await replayUnrecordedRequests(
			context.core,
			coreStreams(context, reservation.worktree),
			work,
		);
			return await drive(work, reservation, context);
		});
	} catch (error) {
		await restoreUnstartedReservation(
			context.checkout,
			reservation,
			previous,
		);
		throw error;
	}
}

export function applyReservationLease(
	reservation: Pick<Reservation, "fence" | "lease_id" | "expires_at">,
	lease: { id: string; expires: string },
): void {
	reservation.fence ??= lease.id;
	reservation.lease_id = lease.id;
	reservation.expires_at = lease.expires;
}

export async function recoverAcceptedPublication(
	checkout: string,
	reservation: Reservation,
	previous: Reservation | null,
	forge: Forge,
): Promise<void> {
	if (previous?.phase !== "accepted") return;
	if (!/^pr-[1-9]\d*$/.test(reservation.work) && !reservation.lease_id) {
		throw configError(
			`${reservation.work}.reservation`,
			"accepted publication recovery requires a current work lease",
		);
	}
	const acceptedCommit = previous.receipts.commit?.commit;
	const currentHead = (
		await git(reservation.worktree, ["rev-parse", "HEAD"])
	).stdout.trim();
	if (!acceptedCommit || currentHead !== acceptedCommit) {
		throw configError(
			reservation.worktree,
			"accepted reservation no longer matches its committed candidate",
		);
	}
	reservation.phase = "accepted";
	reservation.recovery_action =
		"Recovering the accepted candidate's publication receipts.";
	await saveReservation(checkout, reservation);
	await pushAndDraft(checkout, reservation, false, forge);
}

type NewStartContext = StartOptions & {
	worktreeRoot: string;
	core: CoreApi;
	config: RunnerConfig;
	selected: Adapter;
	selectedName: AdapterName;
	selectedTested: boolean;
	selectedVersion: string | null;
	forge: Forge;
};

async function startNew(context: NewStartContext): Promise<WorkStartResult> {
	if (!context.newWork) throw new Error("missing new work inputs");
	const base =
		context.newWork.base ?? (await defaultBranch(context.worktreeRoot));
	if (context.newWork.lane === "quick") {
		const result = await context.core.workNew({
			...coreStreams(context, context.worktreeRoot),
			title: context.newWork.title,
			type: context.newWork.type,
			work_type: context.newWork.workType,
			lane: "quick",
			base,
		});
		context.onError?.(new RunnerError("TN-USAGE-WORK", "Quick work has no packet; open a pull request for the change.", {
			exitCode: 2,
			fix: "Open a pull request, then run tenet-runner start pr-<number>.",
		}));
		return {
			work: result.work?.alias ?? result.work?.id ?? "quick",
			state: "waiting-human",
			attempt: 0,
			code: "TN-USAGE-WORK",
		};
	}
	await requirePublishRemote(context.worktreeRoot);
	let baseHead: string;
	try {
		baseHead = (await git(context.worktreeRoot, ["rev-parse", base])).stdout.trim();
	} catch (error) {
		if (error instanceof RunnerError && error.code.startsWith("TN-ENV-")) throw error;
		throw new RunnerError(
			"TN-USAGE-WORK",
			`The base branch ${base} could not be resolved: ${commandErrorDetail(error)}`,
			{ exitCode: 2, fix: "Pass --base with an existing local branch or commit, then retry." },
		);
	}
	if (context.forge.preflight) {
		try {
			await context.forge.preflight({ cwd: context.worktreeRoot });
		} catch (error) {
			const environment = githubCliEnvironmentError(error);
			if (environment) throw environment;
			if (error instanceof RunnerError) throw error;
			throw new RunnerError("TN-ENV-GIT-FAILED", `GitHub pull request access could not be verified: ${commandErrorDetail(error)}`, {
				exitCode: 3,
				fix: "Confirm the origin repository and gh authentication, then retry.",
			});
		}
	}
	const creationFingerprint = createHash("sha256")
		.update(
			JSON.stringify({
				title: context.newWork.title,
				type: context.newWork.type,
				workType: context.newWork.workType,
				lane: context.newWork.lane ?? "careful",
				base,
			}),
		)
		.digest("hex");
	const creating = `new-${creationFingerprint.slice(0, 16)}`;
	const creationWorktree = path.join(
		context.worktreeRoot,
		".tenet",
		"runs",
		"new",
		creating,
		"worktree",
	);
	let reservation = await recoverCreationReservation(
		context.worktreeRoot,
		creationFingerprint,
	);
	const recoveringCreation = reservation !== null;
	let detached = reservation?.worktree;
	if (
		reservation?.creation?.target_worktree &&
		(await pathExists(reservation.creation.target_worktree))
	) {
		detached = reservation.creation.target_worktree;
	}
	if (!reservation) {
		reservation = (
			await reserve(
				context.worktreeRoot,
				creating,
				creationWorktree,
				null,
				new Date((context.now?.() ?? new Date()).getTime() + 30 * 60_000),
				1,
				{
					fingerprint: creationFingerprint,
					base_head: baseHead,
					base,
				},
			)
		).reservation;
		detached = creationWorktree;
	}
	if (!detached) throw configError("new.reservation", "missing worktree path");
	if (reservation.creation && !reservation.creation.base) {
		reservation.creation.base = base;
	}
	const usingTargetWorktree =
		reservation.creation?.target_worktree !== undefined &&
		path.resolve(detached) ===
			path.resolve(reservation.creation.target_worktree);
	const targetBranch = reservation.creation?.target_branch;
	if (usingTargetWorktree || reservation.creation?.target_worktree) {
		if (
			!(await pathExists(detached)) ||
			!targetBranch ||
			!(await registeredWorktree(detached, targetBranch))
		) {
			throw configError(
				detached,
				"the new-work worktree is missing, invalid, or on a different branch",
			);
		}
	} else {
		try {
			await newWorktree(context.worktreeRoot, base, detached);
		} catch (error) {
			if (!recoveringCreation) {
				await restoreUnstartedReservation(
					context.worktreeRoot,
					reservation,
					null,
				);
			}
			throw new RunnerError(
				"TN-WORK-STALE",
				`The detached worktree for ${base} could not be prepared: ${commandErrorDetail(error)}`,
				{
					exitCode: 4,
					fix: "Repair the worktree metadata or base checkout, then retry.",
				},
			);
		}
	}
	const streams = coreStreams(context, detached);
	let createdPaths: string[] = [];
	let result: Awaited<ReturnType<CoreApi["workNew"]>>;
	if (reservation.receipts.commit) {
		result = {
			work: {
				alias: reservation.work,
				id: reservation.work,
				station: "build",
				status: "active",
				lane: context.newWork.lane ?? "careful",
				endpoint: null,
			},
			branch: reservation.branch ?? "",
			events: [],
			next: null,
		};
	} else if (reservation.creation?.target_work) {
		const recovered = await workingSnapshot(detached);
		createdPaths = [...recovered.files.keys()];
		result = {
			work: {
				alias: reservation.creation.target_work,
				id: reservation.creation.target_work,
				station: "build",
				status: "active",
				lane: context.newWork.lane ?? "careful",
				endpoint: null,
			},
			branch: reservation.creation.target_branch ?? "",
			events: [],
			next: null,
		};
	} else {
		const beforeNew = await workingSnapshot(detached);
		result = await context.core.workNew({
			...streams,
			title: context.newWork.title,
			type: context.newWork.type,
			work_type: context.newWork.workType,
			...(context.newWork.lane ? { lane: context.newWork.lane } : {}),
			base,
		});
		const afterNew = await workingSnapshot(detached);
		createdPaths = await workingDelta(detached, beforeNew, afterNew);
		if (recoveringCreation) {
			createdPaths = [...new Set([...createdPaths, ...afterNew.files.keys()])];
		}
	}
	await assertCorePaths(createdPaths, new Set(), result.work?.alias, result.branch, detached);
	if (!result.work?.alias || !result.branch) {
		reservation.work = result.work?.id ?? "quick";
		reservation.phase = "waiting-human";
		reservation.recovery_action =
			"Quick work has no packet; the first accepted commit opens its pull request.";
		await saveReservation(context.worktreeRoot, reservation);
		context.onError?.(new RunnerError("TN-USAGE-WORK", "Quick work has no packet; open a pull request for the change.", {
			exitCode: 2,
			fix: "Open a pull request, then run tenet-runner start pr-<number>.",
		}));
		return {
			work: reservation.work,
			state: "waiting-human",
			attempt: reservation.attempt,
			code: "TN-USAGE-WORK",
		};
	}
	const work = result.work.alias;
	const creationReservation = reservationPathKey(
		reservation.work,
		context.worktreeRoot,
	);
	const target = path.join(
		context.worktreeRoot,
		".tenet",
		"runs",
		safeSegment(work),
		"worktree",
	);
	reservation.creation = {
		...reservation.creation,
		fingerprint: creationFingerprint,
		target_work: work,
		target_branch: result.branch,
		target_worktree: target,
	};
	await saveReservation(context.worktreeRoot, reservation);
	reservation.worktree =
		path.resolve(detached) === path.resolve(target)
			? detached
			: await moveWorktree(context.worktreeRoot, detached, work);
	reservation.work = work;
	reservation.branch = result.branch;
	const movedReservation = reservationPathKey(work, context.worktreeRoot);
	await withReservationStateLock(context.worktreeRoot, work, async () => {
		const targetReservation = await readReservation(context.worktreeRoot, work);
		if (
			targetReservation &&
			targetReservation.creation?.fingerprint !== creationFingerprint
		) {
			await assertReservationReplaceable(context.worktreeRoot, work);
		}
		await saveReservation(context.worktreeRoot, reservation);
		if (creationReservation !== movedReservation) {
			await removeCreationReservation(creationReservation);
		}
	});
	if (!reservation.receipts.commit) {
		const baseHead = reservation.creation?.base_head;
		const currentHead = (
			await git(reservation.worktree, ["rev-parse", "HEAD"])
		).stdout.trim();
		if (baseHead && currentHead !== baseHead) {
			const committedPaths = (
				await git(reservation.worktree, [
					"diff",
					"--name-only",
					`${baseHead}..${currentHead}`,
				])
			).stdout
				.split(/\r?\n/)
				.filter(Boolean);
			await assertCorePaths(committedPaths, new Set(), work, reservation.branch, reservation.worktree);
			reservation.receipts.commit = {
				commit: currentHead,
				tree: (
					await git(reservation.worktree, [
						"rev-parse",
						`${currentHead}^{tree}`,
					])
				).stdout.trim(),
				paths: committedPaths,
			};
			await saveReservation(context.worktreeRoot, reservation);
		}
	}
	if (!reservation.receipts.commit) {
		const staged = await git(reservation.worktree, [
			"diff",
			"--cached",
			"--name-only",
		]);
		if (staged.stdout.trim()) {
			throw configError(
				reservation.worktree,
				"workNew found unexpected staged files",
			);
		}
		if (createdPaths.length > 0) {
			await git(reservation.worktree, ["add", "--", ...createdPaths]);
		}
		reservation.receipts.commit = await gitCommit(
			reservation.worktree,
			"Define CP-0055 work packet",
			[`Tenet-Run: ${randomUUID()}`, `Tenet-Task: ${work}`],
		);
		await saveReservation(context.worktreeRoot, reservation);
	}
	if (!reservation.receipts.push || !reservation.receipts.pull_request) {
		await pushAndDraft(context.worktreeRoot, reservation, true, context.forge);
	}
	const lease = await context.core.workLease({
		...coreStreams(context, reservation.worktree),
		work,
		minutes: 30,
	});
	reservation.fence = lease.lease.id;
	reservation.lease_id = lease.lease.id;
	reservation.expires_at = lease.lease.expires;
	reservation.phase = "leased";
	const driveContext: StartContext = {
		...context,
		checkout: context.worktreeRoot,
		cwd: context.cwd,
	};
	return await driveWithLease(work, reservation, driveContext, async () => {
		await saveReservation(context.worktreeRoot, reservation);
		return await drive(work, reservation, driveContext);
	});
}

async function driveWithLease(
	work: string,
	reservation: Reservation,
	context: StartContext,
	operation: () => Promise<WorkStartResult>,
): Promise<WorkStartResult> {
	let result: WorkStartResult;
	try {
		result = await operation();
	} catch (failure) {
		try {
			await releaseCompletedLease(work, reservation, context);
		} catch (releaseError) {
			throw new AggregateError(
				[failure, releaseError],
				"The runner failed and could not release its lease.",
			);
		}
		throw failure;
	}
	await releaseCompletedLease(work, reservation, context);
	return result;
}

async function releaseCompletedLease(
	work: string,
	reservation: Reservation,
	context: StartContext,
): Promise<void> {
	if (
		reservation.lease_id === null ||
		reservation.phase === "running" ||
		reservation.stop_state === "uncertain"
	)
		return;
	await releaseReservationLease(work, reservation, context);
	reservation.stop_state = "released";
	await saveReservation(context.checkout, reservation);
}

async function drive(
	work: string,
	reservation: Reservation,
	context: StartContext,
): Promise<WorkStartResult> {
	const limit = Date.now() + (context.waitMinutes ?? 0) * 60_000;
	const ciDeadline =
		Date.now() + context.config.limits.ci_wait_minutes * 60_000;
	const moves = new Set<string>();
	let pinReason: string | null = null;
	let acceptedStep = reservation.phase === "accepted" ? reservation.step : null;
	while (true) {
		await renewReservationLeaseIfNeeded(work, reservation, context);
		const next = await pinnedNext(work, reservation, context);
		reservation.phase = "reading-state";
		await saveReservation(context.checkout, reservation);
		await captureExternalMove(work, reservation, context);
		if (isClosed(next.work))
			return await reachedAndReleased(work, reservation, context);
		const human = next.next_actions.find((action) => isHumanAction(action) && !advisoryWithRunnable(action, next.next_actions));
		if (human) {
			if (human.action === "tests-not-shown-to-fail") return await stoppedAtTests(work, human.command, pinReason, reservation, context);
			if (human.who.toLowerCase() === "recorder") return await waitingForApproval(work, reservation, context);
			if (context.until === "approval") {
				return await reachedAndReleased(work, reservation, context);
			}
			if (acceptedStep && isCarefulShape(next.work.lane, reservation)) {
				return await waitingForApproval(work, reservation, context);
			}
			if (Date.now() >= limit) {
				reservation.phase = "waiting-human";
				reservation.recovery_action = human.command ?? human.action;
				await saveReservation(context.checkout, reservation);
				context.onError?.(new RunnerError("TN-RUNNER-BUSY", `The runner is waiting for a person's decision on ${work}.`, {
					exitCode: 4,
					fix: human.command ?? `Run tenet next --work ${work} to see the decision.`,
				}));
				return {
					work,
					state: "waiting-human",
					attempt: reservation.attempt,
				};
			}
			await sleep(30_000);
			continue;
		}
		if (
			next.next_actions.some(
				(action) =>
					action.action === "ci/wait-for-evidence" ||
					action.action === "waiting-ci",
			)
		) {
			if (Date.now() >= ciDeadline) {
				reservation.phase = "waiting-ci";
				await saveReservation(context.checkout, reservation);
				return { work, state: "waiting-ci", attempt: reservation.attempt };
			}
			await sleep(30_000);
			continue;
		}
		const action = next.next_actions.find(isEscalation) ?? runnableAfterAdvisory(next.next_actions) ?? next.next_actions[0];
		if (!action) return await reachedAndReleased(work, reservation, context);
		if (!isEscalation(action) && !reservation.publication_base && !/^pr-[1-9]\d*$/.test(work)) {
			reservation.publication_base = await resolvePublicationBase(context.checkout, reservation.creation?.base);
		}
		const assignmentStep = action.command?.match(/(?:^|\s)--step\s+(\S+)/)?.[1];
		if (acceptedStep && actionRunsHost(action) &&
			assignmentStep === acceptedStep && isCarefulShape(next.work.lane, reservation)) {
			return await waitingForApproval(work, reservation, context);
		}
		if (action.action === "move" && action.command) {
			const target = action.command.match(/(?:^|\s)--to\s+(\S+)/)?.[1];
			if (!target) throw configError(action.command, "move action has no --to target");
			if (action.who.toLowerCase() !== "agent" || action.request !== undefined) {
				throw new RunnerError("TN-WORK-STALE", `The move to ${target} needs a person's decision.`, {
					exitCode: 4,
					fix: `Run tenet next --work ${work} and follow the decision before retrying.`,
				});
			}
			if (moves.has(target.toLowerCase())) {
				throw new RunnerError("TN-WORK-STALE", `The same move to ${target} did not advance ${work}.`, {
					exitCode: 4,
					fix: `Run tenet next --work ${work} and reconcile the station before retrying.`,
				});
			}
			moves.add(target.toLowerCase());
			const beforeMove = await workingSnapshot(reservation.worktree);
			if (context.core.workMove) {
				await context.core.workMove({ ...coreStreams(context, reservation.worktree), work, target });
			} else if (action.command.startsWith("tenet ")) {
				await runTenetScript(reservation.worktree, action.command);
			} else {
				throw configError(action.command, "expected a tenet move command");
			}
			const changed = await workingDelta(reservation.worktree, beforeMove, await workingSnapshot(reservation.worktree));
			await assertCorePaths(changed, new Set(), work, reservation.branch, reservation.worktree);
			reservation.move_paths = [...new Set([...(reservation.move_paths ?? []), ...changed])];
			await saveReservation(context.checkout, reservation);
			continue;
		}
		if (actionRunsHost(action)) {
			if (next.work.lane === "careful" || next.work.lane === "deep") await bindBuild(work, next.work.station, reservation, context);
			const terminal = await executeAgentStep(
				work,
				reservation,
				action.command,
				context,
			);
			if (terminal) return terminal;
			if (reservation.phase === "accepted" && isCarefulShape(next.work.lane, reservation)) {
				acceptedStep = reservation.step;
				const afterAcceptance = await pinnedNext(work, reservation, context);
				if (afterAcceptance.next_actions.some(isEscalation)) continue;
				const human = afterAcceptance.next_actions.find((action) => isHumanAction(action) && !advisoryWithRunnable(action, afterAcceptance.next_actions));
				if (human) {
					if (human.who.toLowerCase() === "recorder") return await waitingForApproval(work, reservation, context);
					if (context.until === "approval") return await reachedAndReleased(work, reservation, context);
				}
				const nextAction = runnableAfterAdvisory(afterAcceptance.next_actions) ?? afterAcceptance.next_actions[0];
				const nextStep = nextAction?.command?.match(/(?:^|\s)--step\s+(\S+)/)?.[1];
				if (nextAction && (nextStep !== reservation.step || !nextStep)) continue;
				if (nextStep === reservation.step) return await waitingForApproval(work, reservation, context);
			}
			if (
				context.until === "pull-request" &&
				reservation.receipts.pull_request
			) {
				if (await readyEligible(work, next.work.lane, next.work.station, reservation, context)) {
					await readyPullRequest(reservation, context.forge);
					return await reachedAndReleased(work, reservation, context);
				}
				return isCarefulShape(next.work.lane, reservation)
					? await waitingForApproval(work, reservation, context)
					: await waitingForDraft(work, reservation, context);
			}
			return await waitingForCi(work, reservation, context);
		}
		if (isEscalation(action)) {
			const reason = action.command?.match(/(?:^|\s)--reason\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+))/);
			const trigger = action.command?.match(/(?:^|\s)--trigger\s+(\S+)/)?.[1];
			await context.core.workEscalate({
				...coreStreams(context, reservation.worktree),
				work,
				reason: reason?.[1]?.replace(/\\(["\\])/g, "$1") ?? reason?.[2] ?? reason?.[3] ?? "Runner stop threshold reached.",
				...(trigger ? { trigger } : {}),
			});
			reservation.phase = "escalated";
			await saveReservation(context.checkout, reservation);
			return { work, state: "escalated", attempt: reservation.attempt };
		}
		if (action.command?.startsWith("tenet ")) {
			const output = await runTenetScript(reservation.worktree, action.command);
			if (isPinScript(action)) pinReason = /The baseline is inconclusive: (.+)/.exec(output)?.[1]?.trim() ?? null;
			if (action.action === "verify" || action.card)
				return await waitingForCi(work, reservation, context);
			continue;
		}
		if (context.until === "pull-request" && reservation.receipts.pull_request) {
			if (await readyEligible(work, next.work.lane, next.work.station, reservation, context)) {
				await readyPullRequest(reservation, context.forge);
				return await reachedAndReleased(work, reservation, context);
			}
			return isCarefulShape(next.work.lane, reservation)
				? await waitingForApproval(work, reservation, context)
				: await waitingForDraft(work, reservation, context);
		}
		reservation.phase = "waiting-human";
		reservation.recovery_action = action.command ?? action.action;
		await saveReservation(context.checkout, reservation);
		if (!action.command) {
			context.onError?.(new RunnerError("TN-USAGE-WORK", `No runnable action is available for ${work} at ${next.work.station ?? "its current station"}.`, {
				exitCode: 2,
				fix: `Run tenet next --work ${work} and follow its command, or move to a station with an agent step.`,
			}));
		}
		return { work, state: "waiting-human", attempt: reservation.attempt };
	}
}

function isHumanAction(action: { who: string; request?: unknown }): boolean {
	return ["person", "owner", "recorder"].includes(action.who.toLowerCase()) || action.request !== undefined;
}

function isAdvisory(action: { who: string; action: string; request?: unknown }): boolean {
	return action.who.toLowerCase() === "recorder" && action.action === "approval-detected-only" && action.request === undefined;
}

function advisoryWithRunnable(action: { who: string; action: string; request?: unknown }, actions: Array<{ who: string; action: string; command: string | null }>): boolean {
	return isAdvisory(action) && actions.some((entry) => entry.action === "move" || actionRunsHost(entry) || isPinScript(entry));
}

function runnableAfterAdvisory<T extends { who: string; action: string; command: string | null; request?: unknown }>(actions: T[]): T | undefined {
	return actions.some(isAdvisory)
		? actions.find((action) => action.action === "move" || actionRunsHost(action) || isPinScript(action)) : undefined;
}

function isPinScript(action: { command: string | null }): boolean {
	return /^tenet\s+record\s+--pin-tests(?:\s|$)/.test(action.command ?? "");
}

function isEscalation(action: { action: string }): boolean {
	return action.action === "stop/escalate" || action.action === "escalate";
}

function isCarefulShape(lane: string | null, reservation: Reservation): boolean {
	return (lane === "careful" || lane === "deep") &&
		(reservation.launch_intent?.station === "define" || reservation.step === "shape");
}

/** Drops a build that no longer describes the branch, and notes which definition a new build starts from. */
async function bindBuild(work: string, station: string | null, reservation: Reservation, context: StartContext): Promise<void> {
	delete reservation.launch_binding;
	const candidate = reservation.receipts.build_candidate;
	const head = (await git(reservation.worktree, ["rev-parse", "HEAD"])).stdout.trim();
	if (candidate && (candidate.commit !== head || isDefining(station))) delete reservation.receipts.build_candidate;
	if (station === "build" && context.core.workCriteriaBinding) {
		const { definition_digest, criteria_digest } = await context.core.workCriteriaBinding({ ...coreStreams(context, reservation.worktree), work });
		reservation.launch_binding = { definition_digest, criteria_digest };
	}
	await saveReservation(context.checkout, reservation);
}

function isDefining(station: string | null): boolean {
	return station === null || station === "intake" || station === "define";
}

export async function readyEligible(
	work: string,
	lane: string | null,
	workStation: string | null,
	reservation: Reservation,
	context: Pick<StartContext, "core" | "stdin" | "stdout" | "now">,
): Promise<boolean> {
	if (lane === "quick" || /^pr-[1-9]\d*$/.test(work)) return true;
	const candidate = reservation.receipts.build_candidate;
	const pushed = reservation.receipts.push?.sha;
	if ((lane !== "careful" && lane !== "deep") || isDefining(workStation) || !candidate ||
		!pushed || pushed !== reservation.receipts.commit?.commit || pushed !== candidate.commit ||
		!context.core.workInspect || !context.core.workCriteriaBinding) return false;
	const inspected = await context.core.workInspect({ ...coreStreams(context, reservation.worktree), work });
	const binding = await context.core.workCriteriaBinding({ ...coreStreams(context, reservation.worktree), work });
	if (candidate.definition_digest !== binding.definition_digest || candidate.criteria_digest !== binding.criteria_digest) return false;
	const local = await git(reservation.worktree, ["rev-parse", "--verify", "--quiet", "refs/tenet/records^{commit}"], true);
	if (local.code === 0 && local.stdout.trim() !== reservation.records_revision) return false;
	if (local.code !== 0 && reservation.records_revision) return false;
	if (!context.core.definitionAnswer) return false;
	const answer = await context.core.definitionAnswer({
		...coreStreams(context, reservation.worktree), work, branch: reservation.branch, events: inspected.events ?? [],
	});
	return answer.verdict === "approve";
}

/** The approval is given and the tests are saved, so only an unproven baseline still holds the work at define. */
async function stoppedAtTests(work: string, command: string | null, reason: string | null, reservation: Reservation,
	context: StartContext): Promise<WorkStartResult> {
	const message = "The tests are saved, but they were not shown to fail without the change, so the build cannot start." +
		(reason ? ` ${reason}` : "");
	reservation.phase = "waiting-human";
	reservation.recovery_action = message;
	await saveReservation(context.checkout, reservation);
	context.onError?.(new RunnerError("TN-RUNNER-BUSY", message, {
		exitCode: 4,
		fix: `Correct the project's environment or the tests, then start a new attempt in the work's checkout: ${command ?? `tenet next --work ${work}`}`,
	}));
	return { work, state: "waiting-human", attempt: reservation.attempt };
}

async function waitingForApproval(work: string, reservation: Reservation, context: StartContext): Promise<WorkStartResult> {
	const message = "The define change is saved. The runner is waiting for the recorder to post the Owner's approval request.";
	reservation.phase = "accepted";
	reservation.recovery_action = message;
	await saveReservation(context.checkout, reservation);
	context.onError?.(new RunnerError("TN-RUNNER-BUSY", message, {
		exitCode: 4,
		fix: "The recorder posts the approval request; the runner reads it from the records ref.",
	}));
	return { work, state: "waiting-human", attempt: reservation.attempt };
}

async function waitingForDraft(work: string, reservation: Reservation, context: StartContext): Promise<WorkStartResult> {
	const message = "The pull request remains a draft until the current definition is approved and an accepted build candidate is pushed.";
	reservation.phase = "waiting-human";
	reservation.recovery_action = message;
	await saveReservation(context.checkout, reservation);
	context.onError?.(new RunnerError("TN-RUNNER-BUSY", message, {
		exitCode: 4,
		fix: "Approve the current definition and push an accepted build candidate.",
	}));
	return { work, state: "waiting-human", attempt: reservation.attempt };
}

export function actionRunsHost(action: {
	who: string;
	action: string;
	command: string | null;
}): boolean {
	const assignmentStep = action.command?.match(/(?:^|\s)--step\s+(\S+)/)?.[1];
	return (
		assignmentStep !== undefined &&
		(action.action === "assign" ||
			action.action === "run-loop" ||
			action.who === "agent" ||
			action.action.startsWith("agent/"))
	);
}

async function renewReservationLeaseIfNeeded(
	work: string,
	reservation: Reservation,
	context: StartContext,
): Promise<void> {
	if (
		reservation.lease_id === null ||
		Date.parse(reservation.expires_at) -
			(context.now?.() ?? new Date()).getTime() >=
			10 * 60_000
	)
		return;
	await withReservationStateLock(context.checkout, work, async () => {
		const persisted = await readReservation(context.checkout, work);
		if (
			!persisted ||
			persisted.lease_id !== reservation.lease_id ||
			persisted.fence !== reservation.fence
		) {
			throw configError(
				`${work}.reservation`,
				"reservation changed while renewing the lease",
			);
		}
		const renewed = await context.core.workLease({
			...coreStreams(context, reservation.worktree),
			work,
			minutes: 30,
		});
		persisted.lease_id = renewed.lease.id;
		persisted.expires_at = renewed.lease.expires;
		await saveReservation(context.checkout, persisted);
		reservation.lease_id = renewed.lease.id;
		reservation.expires_at = renewed.lease.expires;
	});
}

async function quickAssignment(
	work: string,
	reservation: Reservation,
	step: string,
	context: StartContext,
): Promise<AssignResult> {
	const number = Number(work.slice("pr-".length));
	let details: { title: string; body: string; files: string[] };
	try {
		details = context.forge.detailsForPullRequest
			? await context.forge.detailsForPullRequest({
					cwd: reservation.worktree,
					number,
				})
			: {
					title: `Pull request ${number}`,
					body: "",
					files: [],
				};
	} catch (error) {
		const environment = githubCliEnvironmentError(error);
		if (environment) throw environment;
		throw new RunnerError(
			"TN-WORK-STALE",
			`${work} details could not be read from the forge: ${commandErrorDetail(error)}`,
			{
				exitCode: 4,
				fix: "Confirm the pull request, origin remote and gh authentication, then retry.",
			},
		);
	}
	const card = await quickBuilderCard(reservation.worktree);
	const allowed = details.files.filter(
		(filename) =>
			filename.length > 0 &&
			!path.isAbsolute(filename) &&
			!path
				.normalize(filename)
				.split(path.sep)
				.some((part) => part === ".."),
	);
	const assignment = {
		schema_version: 1,
		work,
		station: "build",
		step,
		attempt: reservation.attempt,
		card: path.relative(reservation.worktree, card).replaceAll(path.sep, "/"),
		inputs: [
			{
				name: "pull-request",
				source: `pr-${number}`,
				trust: "forge",
				hash: `sha256:${createHash("sha256")
					.update(details.body)
					.digest("hex")}`,
			},
		],
		allowed_paths: allowed.length > 0 ? allowed : ["**"],
		budget_tokens: 20_000,
		deadline: new Date((context.now?.() ?? new Date()).getTime() + 60 * 60_000)
			.toISOString()
			.replace(/\.\d{3}Z$/, "Z"),
		"x-pull-request": {
			number,
			title: details.title,
			body: details.body,
		},
	};
	const directory = path.join(
		context.checkout,
		".tenet",
		"runs",
		safeSegment(work),
		"assignments",
	);
	const filename = path.join(
		directory,
		`build-${safeSegment(step)}-${reservation.attempt}.json`,
	);
	const bytes = `${JSON.stringify(assignment, null, 2)}\n`;
	await writeJsonAtomic(filename, assignment);
	return {
		assignment,
		digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
		path: filename,
	};
}

async function quickBuilderCard(worktree: string): Promise<string> {
	for (const relative of [
		"kit/agents/builder.md",
		".tenet/kit/agents/builder.md",
	]) {
		const candidate = path.join(worktree, ...relative.split("/"));
		try {
			await stat(candidate);
			return candidate;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
	throw configError(
		worktree,
		"the quick-work builder card is missing from the installed kit",
	);
}

async function executeAgentStep(
	work: string,
	reservation: Reservation,
	command: string | null,
	context: StartContext,
): Promise<WorkStartResult | null> {
	const step = command?.match(/(?:^|\s)--step\s+(\S+)/)?.[1];
	if (!step)
		throw configError(command ?? "next action", "agent action has no --step");
	const streams = coreStreams(context, reservation.worktree);
	await renewReservationLeaseIfNeeded(work, reservation, context);
	await clearTestLeftovers(reservation.worktree);
	// Checks write their report here, and not every test runner creates the folder.
	await mkdir(path.join(reservation.worktree, ".tenet", "reports"), { recursive: true });
	const beforeAssignment = await workingSnapshot(reservation.worktree);
	const quick = /^pr-[1-9]\d*$/.test(work);
	const assignment = quick
		? await quickAssignment(work, reservation, step, context)
		: await context.core.workAssign({ ...streams, work, step });
	const beforeCore = await workingSnapshot(reservation.worktree);
	const assignmentChanges = await workingDelta(reservation.worktree, beforeAssignment, beforeCore);
	const assignmentArtifacts = await assignmentLocalPaths(reservation.worktree, work, assignment);
	await assertCorePaths(assignmentChanges, assignmentArtifacts, work, reservation.branch, reservation.worktree);
	const assignmentCorePaths = assignmentChanges.filter((filename) => !assignmentArtifacts.has(filename));
	const actor = assignment.assignment.card;
	const runId = randomUUID();
	const subruns = [
		{
			step,
			attempt: assignment.assignment.attempt,
			assignment_digest: assignment.digest,
		},
	];
	reservation.adapter = context.selectedName;
	reservation.phase = "launch-intent";
	reservation.step = step;
	reservation.run_id = runId;
	reservation.launch_intent = {
		adapter: context.selectedName,
		station: assignment.assignment.station,
		step,
		attempt: assignment.assignment.attempt,
		assignment_digest: assignment.digest,
	};
	await saveReservation(context.checkout, reservation);
	let hostVersion: string | null;
	try {
		hostVersion = await context.selected.version();
	} catch (error) {
		throw adapterFailure(context.selectedName, error);
	}
	if (hostVersion !== context.selectedVersion) {
		throw configError(
			`${context.selectedName}.version`,
			`adapter version changed from ${context.selectedVersion ?? "unknown"} to ${hostVersion ?? "unknown"}`,
		);
	}
	await recordOnce(
		context.core,
		streams,
		startedRecord(
			work,
			runId,
			context.selectedName,
			{
				adapter: context.selectedName,
				host_version: hostVersion ?? "unknown",
				platform: process.platform,
				tested: context.selectedTested,
				allow_untested: context.allowUntested ?? false,
				usd_cap:
					context.config.limits.usd_per_step === undefined
						? null
						: context.selectedName === "claude-code"
							? "declared"
							: "unenforced",
			},
			actor,
		),
	);
	let terminalRecorded = false;
	let lastState: AdapterStatus = { state: "failed" };
	const recordTerminal = async (state: AdapterStatus): Promise<void> => {
		terminalRecorded = true;
		await recordOnce(
			context.core,
			streams,
			terminalEndRecord(work, runId, state, subruns),
		);
	};
	try {
		const beforeHost = await workingSnapshot(reservation.worktree);
		const corePaths = [...new Set([...(reservation.move_paths ?? []), ...assignmentCorePaths, ...await workingDelta(
			reservation.worktree,
			beforeCore,
			beforeHost,
		)])].sort();
		await assertCorePaths(corePaths, new Set(), work, reservation.branch, reservation.worktree);
		const keep =
			context.keepTranscripts ?? context.config.transcripts === "keep";
		const logPath = path.join(
			context.checkout,
			".tenet",
			"runs",
			safeSegment(work),
			"logs",
			`${step}-${reservation.attempt}.log`,
		);
		if (keep) await prepareLog(context.checkout, logPath);
		reservation.phase = "launching";
		reservation.stop_state = "uncertain";
		reservation.recovery_action =
			"Host launch is in progress; stop it before replacing this reservation.";
		const launch = await withReservationStateLock(
			context.checkout,
			work,
			async () => {
				await saveReservation(context.checkout, reservation);
				try {
					await context.beforeHostStart?.();
				} catch (error) {
					reservation.phase = "launch-failed";
					reservation.stop_state = "none";
					reservation.recovery_action =
						"The pre-launch check failed before the host was started.";
					await saveReservation(context.checkout, reservation);
					throw error;
				}
				let started: AdapterStart;
				try {
					started = await context.selected.start({
						attempt: reservation.attempt,
						workdir: reservation.worktree,
						card: assignment.assignment.card,
						skill: assignment.assignment.skill ?? "",
						assignment_path: path.resolve(
							reservation.worktree,
							assignment.path,
						),
						...(assignment.assignment.budget_tokens !== undefined
							? { budget_tokens: assignment.assignment.budget_tokens }
							: {}),
						timeout_minutes: context.config.limits.timeout_minutes,
						...(context.config.limits.usd_per_step !== undefined
							? { max_budget_usd: context.config.limits.usd_per_step }
							: {}),
						keep_transcript: keep,
						log_path: logPath,
					});
				} catch (error) {
					if (error instanceof HostLaunchStoppedError) {
						reservation.phase = "launch-failed";
						reservation.stop_state = "none";
						reservation.recovery_action =
							"The failed launch was stopped and confirmed.";
						await saveReservation(context.checkout, reservation);
						throw adapterFailure(context.selectedName, error.original);
					}
					if (error instanceof UncertainHostStopError) {
						reservation.phase = "stopping-uncertain";
						reservation.stop_state = "uncertain";
						reservation.recovery_action =
							"Adapter launch failed and host termination could not be confirmed.";
					} else {
						reservation.phase = "launch-failed";
						reservation.stop_state = "none";
						reservation.recovery_action =
							"Adapter preflight failed before the host was started.";
					}
					await saveReservation(context.checkout, reservation);
					throw error instanceof UncertainHostStopError
						? new RunnerError(
								"TN-RUNNER-BUSY",
								`${work} has an uncertain host stop.`,
								{
									exitCode: 4,
									fix: "Confirm that the recorded host is gone with stop --release-uncertain, then retry.",
								},
							)
						: adapterFailure(context.selectedName, error);
				}
				await persistStartedRun({
					work,
					reservation,
					launch: started,
					persist: async () =>
						await saveReservation(context.checkout, reservation),
					cancel: async () => await context.selected.cancel(started.run_id),
					consumeCancelled: async () => {
						await context.selected.status(started.run_id);
					},
				});
				return started;
			},
		);
		let state = await pollAdapter(
			context.selected,
			launch.run_id,
			context.config.limits.timeout_minutes,
			context.now,
			async () => {
				await context.beforeHostPoll?.();
				await renewReservationLeaseIfNeeded(work, reservation, context);
			},
		);
		lastState = state;
		if (state.state === "running") {
			await context.selected.cancel(launch.run_id);
			state = await context.selected.status(launch.run_id);
			lastState = state;
			if (state.state === "running") {
				reservation.phase = "stopping-uncertain";
				reservation.stop_state = "uncertain";
				reservation.recovery_action =
					"The host did not confirm cancellation; inspect and stop it manually.";
				await saveReservation(context.checkout, reservation);
				throw new RunnerError("TN-GATE-STOP", `${actor} timed out.`, {
					exitCode: 1,
					fix: "Confirm the host is stopped, inspect the local logs, and retry.",
				});
			}
		}
		reservation.phase = state.state;
		if (state.state === "failed" || state.state === "cancelled") {
			const terminalState = { ...state, state: state.state };
			return await terminalAdapterResult(
				work,
				reservation,
				actor,
				terminalState,
				recordTerminal,
				context,
			);
		}
		const output = await context.selected.result(launch.run_id);
		const results = await clearStep(reservation.worktree, beforeHost, output);
		const afterHost = await workingSnapshot(reservation.worktree);
		const validatedOutputs = await validateAdapterOutputs(
			reservation.worktree,
			beforeHost,
			afterHost,
			results,
			assignment.assignment.allowed_paths,
			context.core.pathMatches,
		);
		if (keep) {
			reservation.receipts.transcript = {
				path: logPath,
				sha256: await transcriptDigest(logPath),
			};
		}
		const resultFile = path.join(
			reservation.worktree,
			".tenet",
			"runner",
			"results",
			`${safeSegment(work)}-${step}-${assignment.assignment.attempt}.json`,
		);
		await writeJsonAtomic(resultFile, {
			work,
			step,
			attempt: assignment.assignment.attempt,
			assignment_digest: assignment.digest,
			outputs: validatedOutputs.resultReceipts,
			proposed_events: await proposedEvents(output, assignment.assignment, work, reservation, context),
			...(await resultEvidence(output, assignment.assignment)),
			...(judgeResult(output)),
		});
		const resultSha256 = createHash("sha256")
			.update(await readFile(resultFile))
			.digest("hex");
		reservation.pending_acceptance = {
			actor,
			result_file: path.relative(reservation.worktree, resultFile),
			quick,
			output_paths: validatedOutputs.paths,
			allowed_paths: assignment.assignment.allowed_paths,
			core_paths: corePaths,
			assignment_path: assignment.path,
			station: assignment.assignment.station,
			step: assignment.assignment.step,
			attempt: assignment.assignment.attempt,
			assignment_digest: assignment.digest,
			result_sha256: resultSha256,
			before_core: storeWorkingSnapshot(beforeCore),
			before_result: storeWorkingSnapshot(afterHost),
			terminal_state: state,
			subruns,
		};
		reservation.phase = "accepting";
		reservation.recovery_action =
			"Adapter result is durable; reconciling core acceptance before publication.";
		await saveReservation(context.checkout, reservation);
		await completeAcceptedResult(work, reservation, context, recordTerminal);
		return null;
	} catch (error) {
		if (
			reservation.phase === "accepting" &&
			terminalRecorded === false &&
			asRunnerError(error).code === "TN-WORK-STALE"
		) {
			delete reservation.pending_acceptance;
			reservation.phase = "stale-result";
			reservation.recovery_action =
				"The core conclusively refused the pending result.";
			await saveReservation(context.checkout, reservation);
		}
		const acceptanceStillPending =
			reservation.phase === "accepting" &&
			reservation.pending_acceptance !== undefined;
		if (!terminalRecorded && !acceptanceStillPending) {
			try {
				await recordTerminal({ ...lastState, state: "failed" });
			} catch (recordError) {
				throw new AggregateError(
					[error, recordError],
					"Runner step failed and its terminal record could not be written.",
				);
			}
		}
		throw error;
	}
}

function judgeResult(output: { summary: unknown; "x-judge"?: unknown }): { "x-judge"?: unknown } {
	if (output["x-judge"] !== undefined) return { "x-judge": output["x-judge"] };
	let summary = output.summary;
	if (typeof summary === "string") {
		try { summary = JSON.parse(summary) as unknown; } catch { return {}; }
	}
	if (typeof summary !== "object" || summary === null || Array.isArray(summary)) return {};
	const judge = (summary as Record<string, unknown>)["x-judge"];
	return judge === undefined ? {} : { "x-judge": judge };
}

async function proposedEvents(
	output: { summary: unknown; proposed_events?: unknown[] },
	assignment: AssignResult["assignment"],
	work: string,
	reservation: Reservation,
	context: StartContext,
): Promise<unknown[]> {
	if (output.proposed_events !== undefined) {
		if (!Array.isArray(output.proposed_events)) throw configError("adapter.proposed_events", "the host proposed_events must be an array");
		return output.proposed_events;
	}
	let summary = output.summary;
	if (typeof summary === "string") {
		const text = summary;
		try { summary = JSON.parse(text) as unknown; }
		catch {
			if (text.trim().startsWith("{") || text.trim().startsWith("[")) {
				throw configError("adapter.summary", "the host summary looks like JSON but is malformed");
			}
			return [];
		}
	}
	if (typeof summary !== "object" || summary === null || Array.isArray(summary)) return [];
	const value = summary as Record<string, unknown>;
	if (value.proposed_events !== undefined) {
		if (!Array.isArray(value.proposed_events)) throw configError("adapter.proposed_events", "the host proposed_events must be an array");
		return value.proposed_events;
	}
	if (assignment.step !== "review" || !("findings" in value)) return [];
	if (!Array.isArray(value.findings)) throw configError("adapter.findings", "the reviewer findings must be an array");
	if (!context.core.workCriteriaBinding) throw configError("review.findings", "the core cannot bind the reviewed definition and criteria");
	const binding = await context.core.workCriteriaBinding({ ...coreStreams(context, reservation.worktree), work });
	const resolved = new Set(Array.isArray(value.resolved) ? value.resolved : []);
	const open = value.findings.some((finding) =>
		typeof finding === "object" && finding !== null && (finding as { substantiated?: unknown }).substantiated === true &&
		!resolved.has((finding as { id?: unknown }).id));
	const result = typeof value.result === "string" && ["pass", "fail", "inconclusive", "skipped", "unknown"].includes(value.result)
		? value.result : open ? "fail" : "pass";
	const payload = {
		round: typeof value.round === "number" ? value.round : assignment.attempt,
		judge: typeof value.judge === "string" ? value.judge : assignment.card,
		model_family: typeof value.model_family === "string" ? value.model_family : "unknown",
		status: value.status === "incomplete" ? "incomplete" : "complete",
		findings: value.findings,
		invalid: Array.isArray(value.invalid) ? value.invalid : [],
		resolved: Array.isArray(value.resolved) ? value.resolved : [],
		requires_human: value.requires_human === true,
	};
	return [{ type: "evidence.recorded", data: {
		kind: "review",
		subject: { kind: "definition", digest: "sha256:" + sha256(jcs({ definition: binding.definition_digest, criteria: binding.criteria_digest })) },
		claims: ["review-converged"], method: "review", result, producer: { source: "local" }, payload,
	} }];
}

async function resultEvidence(
	output: { summary: unknown; evidence?: unknown[] },
	assignment: AssignResult["assignment"],
): Promise<{ evidence?: string[] }> {
	let value = output.evidence;
	if (value === undefined && typeof output.summary === "object" && output.summary !== null && !Array.isArray(output.summary)) {
		value = (output.summary as Record<string, unknown>).evidence as unknown[] | undefined;
	}
	const card = assignment.card.split(/[\\/]/).pop()?.replace(/\.md$/i, "");
	const required = card === "test-writer" || assignment.station === "define" && assignment.step === "tests";
	if (value === undefined) {
		if (required) throw new RunnerError("TN-WORK-PIN", "The test writer did not return baseline failure evidence.", {
			exitCode: 1, fix: "Return evidence naming the failing baseline case before the change.",
		});
		return {};
	}
	if (!Array.isArray(value) || value.length === 0) {
		throw new RunnerError("TN-WORK-PIN", "The test writer returned empty or invalid baseline failure evidence.", {
			exitCode: 1, fix: "Return a nonempty evidence array naming the failing baseline case.",
		});
	}
	const evidence: string[] = [];
	for (const entry of value) {
		if (typeof entry !== "string" || entry.trim().length === 0) {
			throw new RunnerError("TN-WORK-PIN", "The test writer returned empty or invalid baseline failure evidence.", {
				exitCode: 1, fix: "Return a nonempty evidence array naming the failing baseline case.",
			});
		}
		evidence.push(entry);
	}
	return { evidence };
}

async function captureExternalMove(work: string, reservation: Reservation, context: StartContext): Promise<void> {
	const root = await activePacketRoot(reservation.worktree, work, reservation.branch);
	if (!root) return;
	const dirty = (await outstandingPaths(reservation.worktree)).filter((filename) =>
		filename.toLowerCase().startsWith(root.toLowerCase()));
	const packet = dirty.find((filename) => filename.toLowerCase() === `${root}packet.yaml`.toLowerCase());
	const events = dirty.filter((filename) => filename.toLowerCase().startsWith(`${root}events/`.toLowerCase()) && filename.endsWith(".json"));
	if (!packet || !events.length) return;
	const parsed = await readYaml(path.join(reservation.worktree, ...packet.split("/")));
	if (!plainObject(parsed) || (parsed.stage !== "build" && parsed.stage !== "verify")) return;
	const matching: string[] = [];
	for (const filename of events) {
		const raw = await readLocalArtifact(reservation.worktree, filename, false);
		if (!raw) continue;
		const event = parseLocalArtifact(filename, raw);
		if (plainObject(event) && event.type === "work.moved" && event.work === work &&
			plainObject(event.data) && event.data.station === parsed.stage) matching.push(filename);
	}
	if (!matching.length) return;
	const paths = [...new Set([...(reservation.move_paths ?? []), packet, ...matching])];
	await assertCorePaths(paths, new Set(), work, reservation.branch, reservation.worktree);
	if (JSON.stringify(paths) !== JSON.stringify(reservation.move_paths ?? [])) {
		reservation.move_paths = paths;
		await saveReservation(context.checkout, reservation);
	}
}

type AcceptanceContext = Pick<
	StartContext,
	"checkout" | "core" | "forge" | "stdin" | "stdout" | "now"
>;

export async function completeAcceptedResult(
	work: string,
	reservation: Reservation,
	context: AcceptanceContext,
	recordTerminal: (state: AdapterStatus) => Promise<void>,
): Promise<void> {
	const pending = reservation.pending_acceptance;
	if (!pending)
		throw configError(`${work}.reservation`, "missing pending acceptance");
	const resultFile = path.resolve(reservation.worktree, pending.result_file);
	if (!inside(reservation.worktree, resultFile)) {
		throw configError(resultFile, "pending result file escaped the worktree");
	}
	const persistedBytes = await readFile(resultFile);
	const persistedDigest = createHash("sha256")
		.update(persistedBytes)
		.digest("hex");
	if (
		typeof pending.result_sha256 !== "string" ||
		persistedDigest !== pending.result_sha256
	) {
		throw configError(
			resultFile,
			"pending result file changed after its durable acceptance snapshot",
		);
	}
	const persistedResult: unknown = JSON.parse(persistedBytes.toString("utf8"));
	if (
		!plainObject(persistedResult) ||
		!("outputs" in persistedResult) ||
		!Array.isArray(persistedResult.outputs) ||
		!persistedResult.outputs.every(
			(output): output is string => typeof output === "string",
		)
	) {
		throw configError(resultFile, "pending result file is malformed");
	}
	await validateStoredOutputReceipts(
		reservation.worktree,
		persistedResult.outputs,
		pending.allowed_paths,
		context.core.pathMatches,
	);
	const persistedOutputs = persistedResult.outputs.map(resultPath).sort();
	if (
		persistedOutputs.length !== pending.output_paths.length ||
		persistedOutputs.some(
			(filename, index) => filename !== pending.output_paths.toSorted()[index],
		)
	) {
		throw configError(
			resultFile,
			"pending result receipts no longer match the durable acceptance intent",
		);
	}
	const beforeResult = restoreWorkingSnapshot(pending.before_result);
	const beforeAcceptance = await workingSnapshot(reservation.worktree);
	const recoveredCommit = beforeAcceptance.head !== beforeResult.head;
	const beforeAcceptanceChanges = await workingDelta(reservation.worktree, beforeResult, beforeAcceptance);
	const priorAcceptanceArtifacts = await acceptanceLocalPaths(
		reservation.worktree, work, reservation, pending, persistedResult, beforeAcceptanceChanges, false,
	);
	if (!recoveredCommit) {
		const expectedBeforeCore = pending.commit_intent
			? restoreWorkingSnapshot(pending.commit_intent.snapshot)
			: pending.interrupted_core
				? restoreWorkingSnapshot(pending.interrupted_core)
				: beforeResult;
		const changed = await workingDelta(
			reservation.worktree,
			expectedBeforeCore,
			beforeAcceptance,
		);
		const recoveryEvents = await recoveryEventPaths(reservation.worktree, work, pending.recovery_events ?? [], changed);
		const unexpected = changed.filter((filename) => !priorAcceptanceArtifacts.has(filename) &&
			!recoveryEvents.has(filename));
		if (unexpected.length > 0) {
			throw configError(
				unexpected[0] ?? reservation.worktree,
				"acceptance recovery found worktree changes outside the durable result snapshot",
			);
		}
	}
	let accepted: { accepted: boolean };
	try {
		accepted =
			recoveredCommit || pending.commit_intent
				? { accepted: true }
				: pending.quick
					? { accepted: true }
					: await context.core.workResult({
							...coreStreams(context, reservation.worktree),
							work,
							file: resultFile,
						});
	} catch (error) {
		if (!recoveredCommit) {
			pending.interrupted_core = storeWorkingSnapshot(
				await workingSnapshot(reservation.worktree),
			);
			await saveReservation(context.checkout, reservation);
		}
		throw error;
	}
	if (!accepted.accepted) {
		await recordTerminal({
			...pending.terminal_state,
			state: "failed",
		});
		delete reservation.pending_acceptance;
		reservation.phase = "stale-result";
		reservation.recovery_action =
			"The core conclusively refused the pending result.";
		await saveReservation(context.checkout, reservation);
		throw new RunnerError(
			"TN-WORK-STALE",
			"The core did not accept the adapter result.",
			{
				exitCode: 4,
				fix: "Discard the stale result and run the current assignment again.",
			},
		);
	}
	const afterCore = await workingSnapshot(reservation.worktree);
	const acceptedCorePaths = await workingDelta(reservation.worktree, beforeResult, afterCore);
	const acceptanceArtifacts = await acceptanceLocalPaths(
		reservation.worktree, work, reservation, pending, persistedResult, acceptedCorePaths, true,
	);
	const acceptedHead = afterCore.head;
	const alreadyCommitted = acceptedHead !== beforeResult.head;
	if (alreadyCommitted) {
		const count = await git(reservation.worktree, [
			"rev-list",
			"--count",
			`${beforeResult.head}..${acceptedHead}`,
		]);
		const parent = await git(
			reservation.worktree,
			["rev-parse", `${acceptedHead}^`],
			true,
		);
		if (
			count.stdout.trim() !== "1" ||
			parent.code !== 0 ||
			parent.stdout.trim() !== beforeResult.head
		) {
			throw configError(
				acceptedHead,
				"acceptance recovery found unexpected intervening commits",
			);
		}
		const committedPaths = await git(reservation.worktree, [
			"diff",
			"--name-only",
			"-z",
			beforeResult.head,
			acceptedHead,
		]);
		const paths = committedPaths.stdout.split("\0").filter(Boolean).sort();
		const actualTree = (
			await git(reservation.worktree, ["rev-parse", `${acceptedHead}^{tree}`])
		).stdout.trim();
		const receipt =
			reservation.receipts.commit?.commit === acceptedHead
				? reservation.receipts.commit
				: undefined;
		const expectedTree = pending.commit_intent?.tree ?? receipt?.tree;
		const expectedPaths = (
			pending.commit_intent?.paths ?? receipt?.paths
		)?.toSorted();
		const expectedParent = pending.commit_intent?.parent ?? beforeResult.head;
		if (
			!expectedTree ||
			!expectedPaths ||
			expectedParent !== beforeResult.head ||
			actualTree !== expectedTree ||
			paths.length !== expectedPaths.length ||
			paths.some((filename, index) => filename !== expectedPaths[index])
		) {
			throw configError(
				acceptedHead,
				"acceptance recovery found a commit without its durable tree intent",
			);
		}
		const dirty = (await outstandingPaths(reservation.worktree)).filter((filename) => !acceptanceArtifacts.has(filename));
		if (dirty.length > 0) {
			throw configError(
				dirty[0] ?? reservation.worktree,
				"acceptance recovery found uncommitted state after the accepted commit",
			);
		}
	} else {
		await assertCorePaths(acceptedCorePaths, acceptanceArtifacts, work, reservation.branch, reservation.worktree);
		const commitCorePaths = acceptedCorePaths.filter((filename) => !acceptanceArtifacts.has(filename));
		await commitAcceptedOutput(
			reservation.worktree,
			work,
			pending.actor,
			pending.output_paths,
			[...new Set([...pending.core_paths, ...commitCorePaths])],
			async (intent) => {
				pending.commit_intent = intent;
				await saveReservation(context.checkout, reservation);
			},
		);
		const afterAccepted = await workingSnapshot(reservation.worktree);
		const acceptedPaths = await workingDelta(
			reservation.worktree,
			restoreWorkingSnapshot(pending.before_core),
			afterAccepted,
		);
		const acceptedPathsSet = new Set([
			...pending.output_paths,
			...pending.core_paths,
			...acceptedCorePaths,
		]);
		for (const filename of acceptedPaths) {
			if (!acceptedPathsSet.has(filename) && !acceptanceArtifacts.has(filename)) {
				throw configError(
					filename,
					"accepted commit state contained a path outside its validated receipts",
				);
			}
		}
	}
	const finalHead = (
		await git(reservation.worktree, ["rev-parse", "HEAD"])
	).stdout.trim();
	reservation.receipts.commit = {
		commit: finalHead,
		tree: (
			await git(reservation.worktree, ["rev-parse", `${finalHead}^{tree}`])
		).stdout.trim(),
		paths: await changedPaths(reservation.worktree),
	};
	reservation.phase = "accepted";
	reservation.recovery_action =
		"Accepted result committed; publishing the candidate.";
	await saveReservation(context.checkout, reservation);
	await recordTerminal(pending.terminal_state);
	delete reservation.pending_acceptance;
	await saveReservation(context.checkout, reservation);
	await pushAndDraft(context.checkout, reservation, false, context.forge);
	if (reservation.move_paths) {
		delete reservation.move_paths;
		await saveReservation(context.checkout, reservation);
	}
}

export async function persistStartedRun(input: {
	work: string;
	reservation: Reservation;
	launch: AdapterStart;
	persist: () => Promise<void>;
	cancel: () => Promise<boolean>;
	consumeCancelled?: () => Promise<void>;
}): Promise<void> {
	const { work, reservation, launch, persist, cancel, consumeCancelled } =
		input;
	reservation.host_identity = launch.process_identity;
	reservation.phase = "running";
	reservation.stop_state = "none";
	reservation.recovery_action = null;
	try {
		await persist();
		return;
	} catch (persistenceError) {
		let confirmed = false;
		let cancellationError: unknown;
		try {
			confirmed = await cancel();
			if (confirmed) await consumeCancelled?.();
		} catch (error) {
			cancellationError = error;
		}
		reservation.phase = confirmed ? "launch-failed" : "stopping-uncertain";
		reservation.stop_state = confirmed ? "stopped" : "uncertain";
		reservation.recovery_action = confirmed
			? "The launched host was stopped after its running state could not be persisted."
			: "The host was launched but its termination could not be confirmed.";
		try {
			await persist();
		} catch (stateError) {
			throw new AggregateError(
				[
					persistenceError,
					...(cancellationError === undefined ? [] : [cancellationError]),
					stateError,
				],
				"The launched host transition could not be persisted or recovered.",
			);
		}
		if (cancellationError !== undefined) {
			throw new AggregateError(
				[persistenceError, cancellationError],
				`The ${work} host checkpoint failed and cancellation failed.`,
			);
		}
		throw persistenceError;
	}
}

async function terminalAdapterResult(
	work: string,
	reservation: Reservation,
	actor: string,
	state: AdapterStatus & { state: "failed" | "cancelled" },
	recordTerminal: (state: AdapterStatus) => Promise<void>,
	context: StartContext,
): Promise<WorkStartResult> {
	if (!reservation.run_id)
		throw configError(`${work}.reservation`, "missing adapter run id");
	const cancelled = state.state === "cancelled";
	reservation.phase = cancelled ? "stopped" : "failed";
	reservation.recovery_action = cancelled
		? `${actor} was cancelled; files were kept for inspection.`
		: `${actor} failed; inspect the local state and retry when ready.`;
	if (cancelled) reservation.stop_state = "stopped";
	await saveReservation(context.checkout, reservation);
	try {
		await recordTerminal(state);
	} finally {
		await releaseReservationLease(work, reservation, context);
		reservation.stop_state = "stopped";
		await saveReservation(context.checkout, reservation);
	}
	return {
		work,
		state: cancelled ? "stopped" : "failed",
		attempt: reservation.attempt,
	};
}

function terminalEndRecord(
	work: string,
	runId: string,
	state: AdapterStatus,
	subruns: unknown[],
) {
	const usage: Usage = state.usage ?? {
		cost: { amount: null, unit: null, status: "unknown" },
	};
	return endedRecord(work, runId, 1, state.state, usage, usage.cost, subruns);
}

/** Refreshes the shared records ref, and like `tenet board` never moves it to a history that does not continue the kept one. */
async function fetchRecords(worktree: string): Promise<void> {
	const records = "refs/tenet/records";
	const incoming = `refs/tenet/staging/runner-${randomUUID()}`;
	// The same object view as the board: no replacement objects and no lazy fetch.
	const plain = (args: string[]) => runTool({
		command: "git", args, cwd: worktree, allowFailure: true,
		env: { GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
	});
	const tip = async (ref: string) =>
		(await plain(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).stdout.trim();
	try {
		const fetched = await plain(["fetch", "--no-tags", "--no-write-fetch-head", "--refmap=", "origin", `${records}:${incoming}`]);
		// Offline, or no records published yet: keep reading what is here.
		if (fetched.code !== 0) return;
		const candidate = await tip(incoming);
		for (let attempt = 0; attempt < 3; attempt += 1) {
			const kept = await tip(records);
			if (candidate && kept === candidate) return;
			if (!candidate || (kept && (await plain(["merge-base", "--is-ancestor", kept, candidate])).code !== 0)) {
				throw new RunnerError("TN-ENV-GIT-FAILED", "The Tenet records on origin do not continue the records kept here.", {
					exitCode: 3,
					fix: "Nothing was replaced. Find out who rewrote refs/tenet/records on origin before you continue.",
				});
			}
			const updated = await plain(["update-ref", records, candidate, kept || "0".repeat(candidate.length)]);
			if (updated.code === 0) return;
		}
		throw new RunnerError("TN-ENV-GIT-FAILED", "Another program kept changing the Tenet records while they were read.", {
			exitCode: 3,
			fix: "Retry when no other Tenet command is running.",
		});
	} finally {
		await plain(["update-ref", "-d", incoming]);
	}
}

async function pinnedNext(
	work: string,
	reservation: Reservation,
	context: StartContext,
): Promise<WorkNextResult> {
	if (!reservation.branch)
		throw configError(`${work}.reservation`, "missing work branch");
	await pinFetchedBranch(reservation.worktree, work, reservation.branch);
	await fetchRecords(reservation.worktree);
	const next = await context.core.workNext({
		...coreStreams(context, reservation.worktree),
		work,
	});
	const local = await git(
		reservation.worktree,
		["rev-parse", "refs/tenet/records"],
		true,
	);
	const expectedRevision = local.code === 0 ? local.stdout.trim() : null;
	if (next.records_revision !== expectedRevision) {
		await fetchRecords(reservation.worktree);
		const retry = await context.core.workNext({
			...coreStreams(context, reservation.worktree),
			work,
		});
		const retryLocal = await git(
			reservation.worktree,
			["rev-parse", "refs/tenet/records"],
			true,
		);
		const retryExpected =
			retryLocal.code === 0 ? retryLocal.stdout.trim() : null;
		if (retry.records_revision !== retryExpected) {
			reservation.phase = "stale-records";
			reservation.recovery_action =
				"Records ref changed during the read; retrying.";
			await saveReservation(context.checkout, reservation);
			return await pinnedNext(work, reservation, context);
		}
		reservation.records_revision = retry.records_revision;
		return retry;
	}
	reservation.records_revision = next.records_revision;
	return next;
}

export async function pinFetchedBranch(
	worktree: string,
	work: string,
	branch: string,
): Promise<void> {
	const fetched = await git(
		worktree,
		["fetch", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`],
		true,
	);
	if (fetched.code !== 0) {
		throw new RunnerError(
			"TN-WORK-STALE",
			`${work} could not be fetched from origin.`,
			{
				exitCode: 4,
				fix: "Restore or update the work branch on origin, then retry.",
			},
		);
	}
	const head = await git(worktree, ["rev-parse", "HEAD"]);
	const remote = await git(worktree, [
		"rev-parse",
		`refs/remotes/origin/${branch}`,
	]);
	if (head.stdout.trim() !== remote.stdout.trim()) {
		throw new RunnerError(
			"TN-WORK-STALE",
			`${work} changed on origin after its local worktree was prepared.`,
			{
				exitCode: 4,
				fix: "Inspect the remote change, reconcile it explicitly, and retry.",
			},
		);
	}
}

async function prepareLog(checkout: string, filename: string): Promise<void> {
	const relative = path.relative(checkout, filename).replaceAll(path.sep, "/");
	const tracked = await git(
		checkout,
		["ls-files", "--error-unmatch", relative],
		true,
	);
	if (tracked.code === 0)
		throw configError(filename, "tracked log path is not allowed");
	const ignored = await git(checkout, ["check-ignore", "-q", relative], true);
	if (ignored.code !== 0) {
		const common = await git(checkout, ["rev-parse", "--git-common-dir"]);
		const exclude = path.resolve(
			checkout,
			common.stdout.trim(),
			"info",
			"exclude",
		);
		await mkdir(path.dirname(exclude), { recursive: true });
		await appendFile(exclude, "\n.tenet/runs/\n", "utf8");
	}
	await mkdir(path.dirname(filename), { recursive: true });
}

async function pushAndDraft(
	checkout: string,
	reservation: Reservation,
	forceDraft: boolean,
	forge: Forge,
): Promise<void> {
	if (!reservation.branch)
		throw configError("push", "reservation has no branch");
	const before = await git(reservation.worktree, ["rev-parse", "HEAD"]);
	const tree = await git(reservation.worktree, ["rev-parse", "HEAD^{tree}"]);
	const sha = before.stdout.trim();
	if (
		reservation.phase === "accepted" &&
		reservation.receipts.commit?.commit !== sha
	) {
		throw configError(
			reservation.worktree,
			"accepted reservation no longer matches its committed candidate",
		);
	}
	const base = reservation.publication_base ?? reservation.creation?.base ?? await defaultBranch(checkout);
	let rows: PullRequestReceipt[];
	try {
		rows = await forge.findPullRequests({
			cwd: reservation.worktree,
			head: reservation.branch,
			base,
		});
	} catch (error) {
		throw publicationFailure(reservation.branch, error);
	}
	if (rows.length > 1) {
		throw configError("pull request", "more than one open pull request matches the branch");
	}
	let push: Awaited<ReturnType<typeof git>>;
	let confirmed: Awaited<ReturnType<typeof git>>;
	try {
		push = await git(reservation.worktree, [
			"push",
			"origin",
			`HEAD:refs/heads/${reservation.branch}`,
		]);
		confirmed = await git(reservation.worktree, [
			"ls-remote",
			"origin",
			`refs/heads/${reservation.branch}`,
		]);
	} catch (error) {
		throw publicationFailure(reservation.branch, error);
	}
	if (!confirmed.stdout.startsWith(sha)) {
		throw new Error(`Push receipt did not match ${sha}`);
	}
	reservation.receipts.push = {
		remote: "origin",
		ref: `refs/heads/${reservation.branch}`,
		sha,
	};
	if (rows.length === 1) {
		const receipt = rows[0];
		if (!receipt) throw configError("pull request", "missing matching receipt");
		reservation.receipts.pull_request = receipt;
	} else if (forceDraft || reservation.receipts.pull_request === undefined) {
		try {
			reservation.receipts.pull_request = await forge.createDraft({
				cwd: reservation.worktree,
				head: reservation.branch,
				base,
			});
		} catch (error) {
			throw publicationFailure(reservation.branch, error);
		}
	}
	reservation.receipts.commit = {
		commit: sha,
		tree: tree.stdout.trim(),
		paths: await changedPaths(reservation.worktree),
	};
	const launched = reservation.launch_intent?.station;
	if (launched === "build") {
		if (reservation.launch_binding) reservation.receipts.build_candidate = { commit: sha, ...reservation.launch_binding };
		else delete reservation.receipts.build_candidate;
	} else if (launched && reservation.receipts.build_candidate) {
		// An accepted later step may add its own records. If it changed anything else, the build has to run again.
		if (isDefining(launched) || !await onlyRecordsChanged(reservation, reservation.receipts.build_candidate.commit, sha))
			delete reservation.receipts.build_candidate;
		else reservation.receipts.build_candidate.commit = sha;
	}
	await saveReservation(checkout, reservation);
	void push;
}

/** True when every path that differs between the two commits is inside the work's own packet folder. */
async function onlyRecordsChanged(reservation: Reservation, from: string, to: string): Promise<boolean> {
	const diff = await git(reservation.worktree, ["diff", "--name-only", "--no-renames", "-z", from, to], true);
	if (diff.code !== 0) return false;
	try {
		await assertCorePaths(diff.stdout.split("\0").filter(Boolean), new Set(), reservation.work, reservation.branch, reservation.worktree);
		return true;
	} catch (error) {
		if (error instanceof RunnerError) return false;
		throw error;
	}
}

function publicationFailure(branch: string, error: unknown): RunnerError {
	return new RunnerError(
		"TN-WORK-STALE",
		`${branch} could not be published to origin: ${commandErrorDetail(error)}`,
		{
			exitCode: 4,
			fix: "Confirm the origin remote, branch permission, and gh authentication, then retry.",
		},
	);
}

async function readyPullRequest(
	reservation: Reservation,
	forge: Forge,
): Promise<void> {
	const pull = reservation.receipts.pull_request;
	if (!pull) throw configError("pull request", "no draft receipt exists");
	try {
		await forge.ready({ cwd: reservation.worktree, number: pull.number });
	} catch (error) {
		throw publicationFailure(reservation.branch ?? "pull request", error);
	}
}

export async function commitAcceptedOutput(
	worktree: string,
	work: string,
	actor: string,
	outputs: string[],
	corePaths: string[],
	persistIntent?: (intent: {
		parent: string;
		tree: string;
		paths: string[];
		snapshot: StoredWorkingSnapshot;
	}) => Promise<void>,
): Promise<void> {
	const allowed = [...new Set([...outputs, ...corePaths])];
	if (allowed.length === 0) return;
	await git(worktree, ["--literal-pathspecs", "add", "--", ...allowed]);
	const commit = await git(
		worktree,
		["--literal-pathspecs", "diff", "--cached", "--quiet", "--", ...allowed],
		true,
	);
	if (commit.code === 0) return;
	await persistIntent?.({
		parent: (await git(worktree, ["rev-parse", "HEAD"])).stdout.trim(),
		tree: (await git(worktree, ["write-tree"])).stdout.trim(),
		paths: [...allowed].sort(),
		snapshot: storeWorkingSnapshot(await workingSnapshot(worktree)),
	});
	await git(worktree, [
		"--literal-pathspecs",
		"commit",
		"--only",
		"-m",
		`Build ${work} with ${actor}`,
		"-m",
		[`Tenet-Agent: ${actor}`, `Tenet-Run: ${randomUUID()}`].join("\n"),
		"--",
		...allowed,
	]);
}

export type WorkingSnapshot = {
	head: string;
	/** Untracked files, and tracked ones that Git reports as changed. */
	files: Map<string, string>;
	index: Map<string, string>;
	/** Tracked files whose content is read whatever Git reports, changed or not; missing in state from before 0.4.8. */
	read?: Map<string, string>;
};

function storeWorkingSnapshot(
	snapshot: WorkingSnapshot,
): StoredWorkingSnapshot {
	return {
		head: snapshot.head,
		...(snapshot.read ? { read: Object.fromEntries(snapshot.read) } : {}),
		files: Object.fromEntries(snapshot.files),
		index: Object.fromEntries(snapshot.index),
	};
}

function restoreWorkingSnapshot(
	snapshot: StoredWorkingSnapshot,
): WorkingSnapshot {
	return {
		head: snapshot.head,
		...(snapshot.read ? { read: new Map(Object.entries(snapshot.read)) } : {}),
		files: new Map(Object.entries(snapshot.files)),
		index: new Map(Object.entries(snapshot.index)),
	};
}

/** Files that running a project's tests leaves behind: check reports and Python's caches. */
const TEST_LEFTOVER = /^\.tenet\/reports\/|(?:^|\/)(?:\.pytest_cache|__pycache__|\.mypy_cache|\.ruff_cache)\//;

/**
 * Deletes untracked test leftovers, so an agent may run the tests but nothing it leaves there reaches a later step.
 * Tracked files, links and every other ignored file stay, and are still refused when an agent changes them.
 */
export async function clearTestLeftovers(cwd: string): Promise<Set<string>> {
	const listed = await git(cwd, ["ls-files", "-z", "--others"]);
	const root = await realpath(cwd);
	const cleared = new Set<string>();
	for (const filename of listed.stdout.split("\0").filter((name) => TEST_LEFTOVER.test(name))) {
		const expected = path.join(root, ...filename.split("/"));
		// A folder that is really a link leads elsewhere: leave it, so the change is refused.
		const parent = await realpath(path.dirname(expected)).catch(() => "");
		if (path.relative(parent, path.dirname(expected)) !== "" || !parent) continue;
		await rm(expected, { force: true });
		cleared.add(filename);
	}
	return cleared;
}

/** Deletes what an agent step may leave behind and returns the results that remain; refuses a result that Git ignores. */
export async function clearStep(cwd: string, before: WorkingSnapshot,
	output: Pick<AdapterOutput, "outputs" | "outputs_collected">): Promise<string[]> {
	const pathOf = (receipt: string) => parseOutputReceipt(receipt)?.path ?? "";
	const cleared = await clearTestLeftovers(cwd);
	const declared = output.outputs_collected ? [] : output.outputs.map(pathOf).filter((filename) => !cleared.has(filename));
	const ignored = await clearIgnored(cwd, before, declared);
	const results = output.outputs.filter((receipt) =>
		!cleared.has(pathOf(receipt)) && !ignored.some((entry) => covers(entry, pathOf(receipt))));
	await refuseIgnored(cwd, results.map(pathOf));
	return results;
}

/**
 * Deletes what an agent step left that the project's own ignore rules cover: new, untracked files matched by a tracked
 * `.gitignore` that is the same as before the step. Everything else stays, and is refused when it is not a result.
 * Returns what it deleted; a name that ends in `/` stands for a whole folder.
 */
export async function clearIgnored(cwd: string, before: WorkingSnapshot, declared: readonly string[]): Promise<string[]> {
	const listed = async (...options: string[]) => (await git(cwd, ["ls-files", "-z", "--others", "--ignored",
		"--exclude-per-directory=.gitignore", ...options])).stdout.split("\0").filter((name) => name && !name.startsWith(".tenet/"));
	const existed = [...before.files.keys()];
	const added: string[] = [];
	// A folder that held a file before the step is looked at file by file.
	for (const entry of await listed("--directory")) {
		if (!existed.some((name) => covers(entry, name))) added.push(entry);
		else if (entry.endsWith("/")) added.push(...(await listed("--", `:(literal)${entry}`)).filter((name) => !before.files.has(name)));
	}
	if (added.length === 0) return [];
	const root = await realpath(cwd);
	const index = await indexSnapshot(cwd);
	const sameRules = new Map<string, boolean>();
	const unchanged = async (rules: string): Promise<boolean> => {
		if (!index.has(rules) || index.get(rules) !== before.index.get(rules)) return false;
		// Compared by content: Git can be told to report a changed file as unchanged.
		return before.read?.get(rules) === createHash("sha256").update(await readFile(path.join(root, rules)).catch(() => "")).digest("hex");
	};
	const cleared: string[] = [];
	for (const [filename, rules] of await ignoreRules(cwd, [...new Set(added)])) {
		if (declared.some((name) => covers(filename, name))) throw configError(filename, ignoredResult);
		if (!sameRules.has(rules)) sameRules.set(rules, await unchanged(rules));
		if (!sameRules.get(rules)) continue;
		const target = path.join(root, ...filename.split("/").filter(Boolean));
		// A folder that is really a link leads elsewhere: leave it, so the change is refused.
		const parent = await realpath(path.dirname(target)).catch(() => "");
		if (!parent || path.relative(parent, path.dirname(target)) !== "") continue;
		const metadata = await lstat(target).catch(() => null);
		if (!metadata) continue;
		if (metadata.isSymbolicLink()) await unlink(target);
		else await rm(target, { force: true, recursive: metadata.isDirectory() });
		cleared.push(filename);
	}
	return cleared;
}

const ignoredResult = "this file is among the agent's results, but Git ignores it, so it cannot be part of the change";

/** Refuses a result that Git ignores for any reason, such as a rule the agent added, whoever listed it. */
export async function refuseIgnored(cwd: string, results: readonly string[]): Promise<void> {
	const names = results.filter((name) => name && !name.startsWith(".tenet/"));
	if (names.length === 0) return;
	const [first] = (await checkIgnore(cwd, [], names)).filter(Boolean);
	if (first) throw configError(first, ignoredResult);
}

/** The NUL-separated answer of `git check-ignore`; a tracked file is never ignored. */
async function checkIgnore(cwd: string, options: string[], filenames: readonly string[]): Promise<string[]> {
	const checked = await runTool({ command: "git", args: ["check-ignore", ...options, "-z", "--stdin"], cwd,
		stdin: filenames.map((name) => `${name}\0`).join(""), allowFailure: true });
	// 1 means that no rule covers any of them.
	if (checked.code > 1) throw configError(cwd, `git check-ignore failed: ${checked.stderr.trim()}`);
	return checked.stdout.split("\0");
}

const covers = (entry: string, filename: string) => filename === entry || (entry.endsWith("/") && filename.startsWith(entry));

/** The `.gitignore` whose rule covers each path. Rules from outside the project, such as a personal ignore file, are left out. */
async function ignoreRules(cwd: string, filenames: readonly string[]): Promise<Array<[string, string]>> {
	const matches: Array<[string, string]> = [];
	const fields = await checkIgnore(cwd, ["-v"], filenames);
	for (let index = 0; index + 3 < fields.length; index += 4) {
		const [rules = "", , pattern = "", filename = ""] = fields.slice(index, index + 4);
		if (/(?:^|\/)\.gitignore$/.test(rules) && !path.isAbsolute(rules) && !pattern.startsWith("!")) matches.push([filename, rules]);
	}
	return matches;
}

/**
 * Tracked files whose content is read whatever Git says: ignore rules, because they decide what is deleted, and files
 * marked `assume-unchanged` or `skip-worktree`, because Git leaves changes to them out of every list.
 */
async function alwaysRead(cwd: string): Promise<string[]> {
	const listed = await git(cwd, ["ls-files", "-v", "-z"]);
	return listed.stdout.split("\0").filter((entry) => /^(?:S|[a-z]) /.test(entry) || /[ /]\.gitignore$/.test(entry)).map((entry) => entry.slice(2));
}

export async function workingSnapshot(cwd: string): Promise<WorkingSnapshot> {
	const head = (await git(cwd, ["rev-parse", "HEAD"])).stdout.trim();
	const result = await git(cwd, [
		"-c",
		"core.fsmonitor=false",
		"ls-files",
		"-z",
		"--modified",
		"--deleted",
		"--others",
	]);
	return { head, files: await contentOf(cwd, result.stdout.split("\0").filter(Boolean)),
		index: await indexSnapshot(cwd), read: await contentOf(cwd, await alwaysRead(cwd)) };
}

async function contentOf(cwd: string, filenames: readonly string[]): Promise<Map<string, string>> {
	const snapshot = new Map<string, string>();
	for (const filename of filenames) {
		if (
			filename.startsWith(".tenet/runner/requests/") ||
			filename.startsWith(".tenet/runner/results/") ||
			filename.startsWith(".tenet/runner/works/")
		)
			continue;
		const absolute = path.resolve(cwd, filename);
		try {
			const metadata = await lstat(absolute);
			if (metadata.isSymbolicLink()) {
				snapshot.set(filename, `symlink:${await readlink(absolute)}`);
				continue;
			}
			const digest = createHash("sha256")
				.update(await readFile(absolute))
				.digest("hex");
			snapshot.set(filename, digest);
		} catch (error) {
			if (!isMissingPath(error)) throw error;
			snapshot.set(filename, "deleted");
		}
	}
	return snapshot;
}

async function outstandingPaths(cwd: string): Promise<string[]> {
	const tracked = await git(cwd, ["diff", "--name-only", "-z", "HEAD"]);
	const untracked = await git(cwd, [
		"ls-files",
		"-z",
		"--others",
		"--exclude-standard",
	]);
	return [
		...new Set([
			...tracked.stdout.split("\0"),
			...untracked.stdout.split("\0"),
		]),
	]
		.filter(Boolean)
		.filter(
			(filename) =>
				!filename.startsWith(".tenet/runner/requests/") &&
				!filename.startsWith(".tenet/runner/results/") &&
				!filename.startsWith(".tenet/runner/works/"),
		)
		.sort();
}

export async function workingDelta(
	cwd: string,
	before: WorkingSnapshot,
	after: WorkingSnapshot,
): Promise<string[]> {
	const paths = new Set([
		...before.files.keys(),
		...after.files.keys(),
		...before.index.keys(),
		...after.index.keys(),
		...(before.read?.keys() ?? []),
		...(after.read?.keys() ?? []),
	]);
	const changed = new Set(
		[...paths].filter(
			(filename) =>
				before.files.get(filename) !== after.files.get(filename) ||
				(before.read && after.read && before.read.get(filename) !== after.read.get(filename)) ||
				before.index.get(filename) !== after.index.get(filename),
		),
	);
	if (before.head !== after.head) {
		const ancestor = await git(
			cwd,
			["merge-base", "--is-ancestor", before.head, after.head],
			true,
		);
		if (ancestor.code !== 0) {
			throw configError(
				after.head,
				"a host rewrote the accepted commit ancestry",
			);
		}
		const commits = await git(cwd, [
			"log",
			"--format=%H",
			`${before.head}..${after.head}`,
		]);
		for (const commit of commits.stdout.split(/\r?\n/).filter(Boolean)) {
			const committed = await git(cwd, [
				"diff-tree",
				"--root",
				"-r",
				"-m",
				"--no-commit-id",
				"--no-renames",
				"--name-only",
				"-z",
				commit,
			]);
			for (const filename of committed.stdout.split("\0").filter(Boolean)) {
				changed.add(filename);
			}
		}
	}
	return [...changed].sort();
}

async function assignmentLocalPaths(
	worktree: string,
	work: string,
	assignment: Awaited<ReturnType<CoreApi["workAssign"]>>,
): Promise<Set<string>> {
	const allowed = new Set<string>();
	const { station, step, attempt } = assignment.assignment;
	if (assignment.assignment.work !== work || !Number.isInteger(attempt) || attempt < 1) return allowed;
	const expected = `.tenet/runs/${safeSegment(work)}/assignments/${safeSegment(station)}-${safeSegment(step)}-${attempt}.json`;
	if (assignment.path.replaceAll("\\", "/") !== expected) return allowed;
	const receipt = expected.replace(/\.json$/, ".receipt.json");
	const rawAssignment = await readLocalArtifact(worktree, expected, true);
	const value = parseLocalArtifact(expected, rawAssignment);
	if (jcs(value) !== jcs(assignment.assignment) || `sha256:${sha256(jcs(value))}` !== assignment.digest) {
		throw configError(expected, "the assignment file does not match the returned assignment digest");
	}
	const receiptValue = parseLocalArtifact(receipt, await readLocalArtifact(worktree, receipt, true));
	if (!plainObject(receiptValue) || !exactKeys(receiptValue, ["assignment_digest", "fence", "actor", "card", "inputs", "checked_at"]) ||
		receiptValue.assignment_digest !== assignment.digest || !(receiptValue.fence === null || typeof receiptValue.fence === "string") ||
		typeof receiptValue.actor !== "string" || !receiptValue.actor || !plainObject(receiptValue.card) ||
		!exactKeys(receiptValue.card, ["name", "digest"]) || receiptValue.card.name !== assignment.assignment.card ||
		typeof receiptValue.card.digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(receiptValue.card.digest) ||
		!Array.isArray(receiptValue.inputs) || !receiptValue.inputs.every((input) =>
			plainObject(input) && exactKeys(input, ["name", "hash"]) && typeof input.name === "string" &&
			typeof input.hash === "string" && /^sha256:[a-f0-9]{64}$/.test(input.hash)) ||
		typeof receiptValue.checked_at !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(receiptValue.checked_at) ||
		!Number.isFinite(Date.parse(receiptValue.checked_at))) {
		throw configError(receipt, "the assignment receipt does not match the returned assignment digest");
	}
	if (assignment.assignment.inputs && jcs(receiptValue.inputs) !== jcs(assignment.assignment.inputs.map(({ name, hash }) => ({ name, hash })))) {
		throw configError(receipt, "the assignment receipt inputs do not match the returned assignment");
	}
	allowed.add(expected);
	allowed.add(receipt);
	return allowed;
}

type AcceptancePaths = { journal: string; result: string };

function acceptancePaths(work: string, station: string, step: string, attempt: number, result: Record<string, unknown>): AcceptancePaths {
	const digest = `sha256:${sha256(jcs(result))}`;
	const root = `.tenet/runs/${safeSegment(work)}`;
	return {
		journal: `${root}/journal/${sha256(digest)}.json`,
		result: `${root}/results/${safeSegment(station)}-${safeSegment(step)}-${attempt}.json`,
	};
}

async function acceptanceLocalPaths(
	worktree: string,
	work: string,
	reservation: Reservation,
	pending: NonNullable<Reservation["pending_acceptance"]>,
	result: Record<string, unknown>,
	changed: string[],
	requireAll = false,
): Promise<Set<string>> {
	const allowed = new Set<string>();
	const station = pending.station ?? reservation.launch_intent?.station;
	const step = pending.step ?? reservation.step ?? (typeof result.step === "string" ? result.step : undefined);
	const attempt = pending.attempt ?? (typeof result.attempt === "number" ? result.attempt : undefined);
	const assignmentDigest = pending.assignment_digest ?? reservation.launch_intent?.assignment_digest;
	const assignmentPath = pending.assignment_path?.replaceAll("\\", "/");
	if (!station || !step || !Number.isInteger(attempt) || (attempt ?? 0) < 1) {
		if (requireAll && !pending.quick) throw configError(`${work}.assignment`, "the accepted result has no exact assignment path");
		return allowed;
	}
	const canonicalAssignment = `.tenet/runs/${safeSegment(work)}/assignments/${safeSegment(station)}-${safeSegment(step)}-${attempt}.json`;
	const expected = acceptancePaths(work, station, step, attempt ?? 0, result);
	const canonical = assignmentPath === canonicalAssignment;
	if (requireAll && !pending.quick && !canonical) {
		throw configError(assignmentPath ?? `${work}.assignment`, "the accepted result has no exact assignment path for this work");
	}
	if (!canonical && !changed.includes(expected.journal) && !changed.includes(expected.result)) return allowed;
	if (result.work !== work || result.step !== step || result.attempt !== attempt ||
		(assignmentDigest !== undefined && result.assignment_digest !== assignmentDigest)) {
		throw configError(expected.result, "the accepted result does not match this work's assignment");
	}
	const journalBytes = await readLocalArtifact(worktree, expected.journal, requireAll && canonical);
	const resultBytes = await readLocalArtifact(worktree, expected.result, requireAll && canonical);
	if (resultBytes && !journalBytes) throw configError(expected.journal, "the accepted result has no matching journal");
	if (journalBytes) {
		const journal = parseLocalArtifact(expected.journal, journalBytes);
		if (!plainObject(journal) || !exactKeys(journal, ["result", "result_path", "events"]) ||
			!plainObject(journal.result) || journal.result_path !== expected.result || !Array.isArray(journal.events)) {
			throw configError(expected.journal, "the acceptance journal is malformed");
		}
		const { accepted_at, digest, ...canonicalResult } = journal.result;
		if (typeof accepted_at !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(accepted_at) ||
			!Number.isFinite(Date.parse(accepted_at)) || digest !== `sha256:${sha256(jcs(result))}` ||
			jcs(canonicalResult) !== jcs(result)) {
			throw configError(expected.journal, "the acceptance journal does not match the returned result");
		}
		if (journal.events.some((event) => !plainObject(event) || typeof event.id !== "string" || typeof event.type !== "string" ||
			event.work !== work || !Array.isArray(event.prev))) {
			throw configError(expected.journal, "the acceptance journal contains an invalid event");
		}
		allowed.add(expected.journal);
	}
	if (resultBytes) {
		const accepted = parseLocalArtifact(expected.result, resultBytes);
		if (!plainObject(accepted) || !("digest" in accepted) || accepted.digest !== `sha256:${sha256(jcs(result))}`) {
			throw configError(expected.result, "the accepted result does not match the returned result digest");
		}
		if (journalBytes) {
			const journal = parseLocalArtifact(expected.journal, journalBytes);
			if (!plainObject(journal) || jcs(journal.result) !== jcs(accepted)) {
				throw configError(expected.result, "the accepted result does not match its journal");
			}
		}
		allowed.add(expected.result);
	}
	return allowed;
}

function plainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value) &&
		(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
	return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

async function recoveryEventPaths(worktree: string, work: string, ids: string[], changed: string[]): Promise<Set<string>> {
	const allowed = new Set<string>();
	const expected = new Set(ids);
	for (const filename of changed) {
		const match = /^tenet\/packets\/([^/]+)\/events\/([^/]+)\.json$/.exec(filename);
		if (!match?.[1] || !match[2] || !match[1].toLowerCase().startsWith(`${work.toLowerCase()}-`) ||
			!expected.has(match[2])) continue;
		const event = parseLocalArtifact(filename, await readLocalArtifact(worktree, filename, true));
		if (!plainObject(event) || event.id !== match[2] || event.work !== work ||
			(event.type !== "lease.taken" && event.type !== "lease.released") || !plainObject(event.data)) {
			throw configError(filename, "the recovery event does not match the returned lease event");
		}
		allowed.add(filename);
	}
	return allowed;
}

async function readLocalArtifact(worktree: string, filename: string, required: boolean): Promise<string | undefined> {
	const parts = filename.split("/");
	let parent = worktree;
	for (const segment of parts.slice(0, -1)) {
		parent = path.join(parent, segment);
		const metadata = await lstat(parent).catch((error) => {
			if (isMissingPath(error)) return undefined;
			throw error;
		});
		if (metadata?.isSymbolicLink()) throw configError(filename, "the core artifact is reached through a linked parent folder");
		if (!metadata && required) throw configError(filename, "the core artifact parent is missing");
	}
	const target = path.resolve(worktree, ...parts);
	const metadata = await lstat(target).catch((error) => {
		if (isMissingPath(error)) return undefined;
		throw error;
	});
	if (!metadata) {
		if (required) throw configError(filename, "the core artifact is missing");
		return undefined;
	}
	if (!metadata.isFile() || metadata.isSymbolicLink()) throw configError(filename, "the core artifact is not a regular file");
	const raw = await readFile(target, "utf8");
	if (!raw.trim()) throw configError(filename, "the core artifact is empty");
	return raw;
}

function parseLocalArtifact(filename: string, raw: string | undefined): unknown {
	if (raw === undefined) throw configError(filename, "the core artifact is missing");
	try {
		return JSON.parse(raw);
	} catch (error) {
		throw configError(filename, `the core artifact is malformed: ${commandErrorDetail(error)}`);
	}
}

async function assertCorePaths(
	paths: string[],
	allowed = new Set<string>(),
	work?: string,
	branch?: string | null,
	worktree?: string,
): Promise<void> {
	const packet = work && worktree ? await activePacketRoot(worktree, work, branch) : undefined;
	for (const filename of paths) {
		const portable = filename.replaceAll("\\", "/");
		const segment = branch?.replace(/^tenet\//i, "");
		const activePacket = packet ?? (work && segment?.toLowerCase().startsWith(`${work.toLowerCase()}-`)
			? `tenet/packets/${segment.toLowerCase()}/` : undefined);
		if (!allowed.has(filename) && (!activePacket || portable.split("/").includes("..") ||
			!portable.toLowerCase().startsWith(activePacket.toLowerCase()))) {
			throw configError(
				filename,
				"the core changed a non-packet path without a validated output receipt",
			);
		}
	}
}

async function activePacketRoot(worktree: string, work: string, branch?: string | null): Promise<string | undefined> {
	const directory = path.join(worktree, "tenet", "packets");
	const entries = await readdir(directory, { withFileTypes: true }).catch((error) => {
		if (isMissingPath(error)) return [];
		throw error;
	});
	const candidates = entries.filter((entry) => entry.isDirectory() && entry.name.toLowerCase().startsWith(`${work.toLowerCase()}-`));
	const segment = branch?.replace(/^tenet\//i, "");
	const branchMatch = segment ? candidates.find((entry) => entry.name.toLowerCase() === segment.toLowerCase()) : undefined;
	if (branchMatch) {
		const packet = await readYaml(path.join(directory, branchMatch.name, "packet.yaml")).catch((error) => {
			if (isMissingPath(error)) return undefined;
			throw error;
		});
		if (plainObject(packet) && typeof packet.id === "string" && packet.id.toLowerCase() !== work.toLowerCase()) return undefined;
		return `tenet/packets/${branchMatch.name}/`;
	}
	const matching: string[] = [];
	for (const entry of candidates) {
		const packet = await readYaml(path.join(directory, entry.name, "packet.yaml")).catch((error) => {
			if (isMissingPath(error)) return undefined;
			throw error;
		});
		if (plainObject(packet) && typeof packet.id === "string" && packet.id.toLowerCase() === work.toLowerCase()) matching.push(entry.name);
	}
	return matching.length === 1 ? `tenet/packets/${matching[0]}/` : undefined;
}

export async function validateAdapterOutputs(
	cwd: string,
	before: WorkingSnapshot,
	after: WorkingSnapshot,
	receipts: string[],
	allowedPaths: string[],
	pathMatches?: (allowedPaths: string[], filename: string) => Promise<boolean>,
): Promise<{ paths: string[]; resultReceipts: string[] }> {
	const outputs = receipts.map(resultPath);
	const allowed = new Set(outputs);
	for (const filename of await workingDelta(cwd, before, after)) {
		if (!allowed.has(filename)) {
			throw configError(
				filename,
				"adapter changed a path outside its hash-accepted outputs",
			);
		}
	}
	const resultReceipts = await validateStoredOutputReceipts(
		cwd,
		receipts,
		allowedPaths,
		pathMatches,
	);
	return { paths: outputs, resultReceipts };
}

async function validateStoredOutputReceipts(
	cwd: string,
	receipts: string[],
	allowedPaths: string[],
	pathMatches?: (allowedPaths: string[], filename: string) => Promise<boolean>,
): Promise<string[]> {
	const resultReceipts: string[] = [];
	for (const receipt of receipts) {
		const parsed = parseOutputReceipt(receipt);
		if (!parsed) {
			throw configError(receipt, "adapter output receipt is invalid");
		}
		const filename = parsed.path;
		const allowed =
			pathMatches === undefined
				? true
				: await pathMatches(allowedPaths, filename);
		if (!allowed) {
			throw configError(
				receipt,
				"adapter output is outside the assignment allowed paths",
			);
		}
		const absolute = path.resolve(cwd, filename);
		if (
			absolute === path.resolve(cwd) ||
			!inside(path.resolve(cwd), absolute)
		) {
			throw configError(receipt, "adapter output path escaped the worktree");
		}
		let metadata: Awaited<ReturnType<typeof lstat>>;
		try {
			metadata = await lstat(absolute);
		} catch (error) {
			if (!isMissingPath(error)) throw error;
			throw configError(receipt, "adapter output is missing");
		}
		if (!metadata.isFile()) {
			throw configError(receipt, "adapter output is not a regular file");
		}
		const actual = createHash("sha256")
			.update(await readFile(absolute))
			.digest("hex");
		if (actual !== parsed.digest) {
			throw configError(
				receipt,
				"adapter output digest did not match the file",
			);
		}
		resultReceipts.push(receipt);
	}
	return resultReceipts;
}

async function gitCommit(
	cwd: string,
	subject: string,
	trailers: string[],
): Promise<{ commit: string; tree: string; paths: string[] }> {
	await git(cwd, ["commit", "-m", subject, "-m", trailers.join("\n")]);
	const commit = await git(cwd, ["rev-parse", "HEAD"]);
	const tree = await git(cwd, ["rev-parse", "HEAD^{tree}"]);
	return {
		commit: commit.stdout.trim(),
		tree: tree.stdout.trim(),
		paths: await changedPaths(cwd),
	};
}

async function runTenetScript(cwd: string, command: string): Promise<string> {
	const words = command.trim().split(/\s+/);
	if (words.shift() !== "tenet")
		throw configError(command, "expected a tenet script step");
	try {
		const { stdout, stderr } = await runTool({ command: "tenet", args: words, cwd });
		return `${stdout}\n${stderr}`;
	} catch (error) {
		throw new RunnerError(
			"TN-WORK-STALE",
			`${command} failed: ${commandErrorDetail(error)}`,
			{
				exitCode: 4,
				fix: "Inspect the command failure, repair the work state, and retry.",
			},
		);
	}
}

export async function pollAdapter(
	adapter: Adapter,
	runId: string,
	timeoutMinutes: number,
	now: () => Date = () => new Date(),
	heartbeat: () => Promise<void> = async () => {},
): Promise<AdapterStatus> {
	const deadline = now().getTime() + timeoutMinutes * 60_000;
	let beat = Number.NEGATIVE_INFINITY;
	while (true) {
		// The lease keeps its ten second pace; the host's status is cheap enough to ask often.
		if (performance.now() - beat >= 10_000) {
			beat = performance.now();
			await heartbeat();
		}
		const status = await adapter.status(runId);
		if (status.state !== "running") return status;
		if (now().getTime() >= deadline) return { state: "running" as const };
		await sleep(250);
	}
}

async function changedPaths(cwd: string): Promise<string[]> {
	const result = await git(cwd, [
		"diff-tree",
		"--no-commit-id",
		"--name-only",
		"-r",
		"HEAD",
	]);
	return result.stdout.split(/\r?\n/).filter(Boolean).sort();
}

async function defaultBranch(cwd: string): Promise<string> {
	const result = await git(
		cwd,
		["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
		true,
	);
	if (result.code === 0) return result.stdout.trim().replace(/^origin\//, "");
	throw new RunnerError("TN-USAGE-WORK", "The base branch is unknown.", {
		exitCode: 2,
		fix: "Pass --base <branch> or run git remote set-head origin --auto.",
	});
}

async function resolvePublicationBase(cwd: string, explicit?: string): Promise<string> {
	const base = explicit ?? await defaultBranch(cwd);
	const local = await git(cwd, ["rev-parse", "--verify", `${base}^{commit}`], true);
	if (local.code === 0) return base;
	const remote = await git(cwd, ["rev-parse", "--verify", `refs/remotes/origin/${base}^{commit}`], true);
	if (remote.code === 0) return base;
	throw new RunnerError("TN-USAGE-WORK", `The base branch ${base} could not be resolved.`, {
		exitCode: 2,
		fix: "Pass --base <branch> with an existing branch or run git remote set-head origin --auto.",
	});
}

function coreStreams(
	context: Pick<StartOptions, "stdin" | "stdout" | "now">,
	cwd: string,
): CoreStreams {
	return {
		cwd,
		stdin: context.stdin ?? process.stdin,
		stdout: context.stdout ?? process.stdout,
		now: context.now ?? (() => new Date()),
	};
}

function withCliOptions(
	config: RunnerConfig,
	options: StartOptions,
): RunnerConfig {
	const copy = structuredClone(config);
	if (options.keepTranscripts) copy.transcripts = "keep";
	return copy;
}

async function reachedAndReleased(
	work: string,
	reservation: Reservation,
	context: StartContext,
): Promise<WorkStartResult> {
	await releaseReservationLease(work, reservation, context);
	reservation.phase = "reached";
	reservation.recovery_action = null;
	reservation.stop_state = "stopped";
	await saveReservation(context.checkout, reservation);
	return { work, state: "reached", attempt: reservation.attempt };
}

async function waitingForCi(
	work: string,
	reservation: Reservation,
	context: StartContext,
): Promise<WorkStartResult> {
	await releaseReservationLease(work, reservation, context);
	reservation.phase = "waiting-ci";
	reservation.recovery_action =
		"Candidate accepted; waiting for matching CI evidence before the next step.";
	reservation.stop_state = "released";
	await saveReservation(context.checkout, reservation);
	return { work, state: "waiting-ci", attempt: reservation.attempt };
}

async function releaseReservationLease(
	work: string,
	reservation: Reservation,
	context: StartContext,
): Promise<void> {
	if (reservation.lease_id !== null) {
		await context.core.workRelease({
			...coreStreams(context, reservation.worktree),
			work,
			lease: reservation.lease_id,
		});
	}
	reservation.lease_id = null;
	reservation.fence = null;
}

async function restoreUnstartedReservation(
	checkout: string,
	reservation: Reservation,
	previous: Reservation | null,
): Promise<void> {
	if (
		!reservationIsConclusivePreHost(reservation) ||
		reservation.pending_acceptance !== undefined ||
		reservation.lease_id !== null ||
		reservation.stop_state === "uncertain"
	) {
		return;
	}
	await withReservationStateLock(checkout, reservation.work, async () => {
		const current = await readReservation(checkout, reservation.work);
		if (!current || current.launched_at !== reservation.launched_at) return;
		if (previous) {
			await saveReservation(checkout, previous);
		} else {
			await rm(await reservationPath(checkout, reservation.work), {
				force: true,
			});
		}
	});
}

function reservationIsConclusivePreHost(reservation: Reservation): boolean {
	return (
		reservation.run_id === null ||
		(reservation.host_identity === null &&
			(reservation.phase === "launch-intent" ||
				reservation.phase === "launch-failed"))
	);
}

function adapterFailure(name: AdapterName, error: unknown): RunnerError {
	return new RunnerError(
		"TN-ENV-ADAPTER-MISSING",
		`${name} could not start: ${commandErrorDetail(error)}`,
		{
			exitCode: 3,
			fix: `Repair or reinstall ${name}, verify its --version output, then retry.`,
		},
	);
}

async function requirePublishRemote(checkout: string): Promise<void> {
	const origin = await git(checkout, ["remote", "get-url", "origin"], true);
	if (origin.code === 0) return;
	throw new RunnerError(
		"TN-ENV-GIT-FAILED",
		"No origin remote is configured for runner publication.",
		{
			exitCode: 3,
			fix: "Add the repository's origin remote, then retry.",
		},
	);
}

function isClosed(work: WorkNextResult["work"]): boolean {
	return (
		work.status === "done" || work.status === "closed" || work.endpoint !== null
	);
}

export async function status(options: { cwd: string; works: string[] }) {
	const loaded = await loadConfig(options.cwd);
	return {
		works: await Promise.all(
			options.works.map((work) => statusReservation(loaded.checkout, work)),
		),
	};
}

export async function stop(options: {
	cwd: string;
	work: string;
	releaseUncertain?: boolean;
}) {
	const loaded = await loadConfig(options.cwd);
	return await stopReservation(
		loaded.checkout,
		options.work,
		options.releaseUncertain ?? false,
	);
}

export function aggregateExit(result: StartResult): number {
	const exits = result.works.map((work) => {
		if (work.state === "reached") return 0;
		if (work.state === "refused") {
			if (work.code?.startsWith("TN-USAGE-")) return 2;
			if (work.code?.startsWith("TN-ENV-")) return 3;
			if (
				work.code?.startsWith("TN-RUNNER-") ||
				work.code?.startsWith("TN-WORK-")
			)
				return 4;
			return 1;
		}
		return 1;
	});
	if (exits.includes(2)) return 2;
	if (exits.includes(3)) return 3;
	if (exits.includes(4)) return 4;
	if (exits.includes(1)) return 1;
	return 0;
}

async function pool<T, R>(
	values: T[],
	size: number,
	run: (value: T) => Promise<R>,
): Promise<R[]> {
	if (!Number.isInteger(size) || size < 1) {
		throw new RunnerError(
			"TN-USAGE-PARALLEL",
			"--parallel must be a positive integer.",
			{ exitCode: 2, fix: "Pass --parallel 1 or another positive integer." },
		);
	}
	const results = new Array<R>(values.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(size, values.length) }, async () => {
			while (true) {
				const index = next;
				next += 1;
				if (index >= values.length) return;
				results[index] = await run(values[index] as T);
			}
		}),
	);
	return results;
}

function sleep(milliseconds: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function transcriptDigest(filename: string): Promise<string> {
	const contents = await stat(filename);
	if (!contents.isFile() || !inside(path.dirname(filename), filename)) {
		throw configError(
			filename,
			"transcript path must name a file inside its log directory",
		);
	}
	return createHash("sha256")
		.update(
			await import("node:fs/promises").then((fs) => fs.readFile(filename)),
		)
		.digest("hex");
}

function reservationPathKey(work: string, checkout: string): string {
	return path.join(
		checkout,
		".tenet",
		"runner",
		"works",
		`${safeSegment(work)}.json`,
	);
}

async function removeCreationReservation(filename: string): Promise<void> {
	await import("node:fs/promises").then((fs) =>
		fs.rm(filename, { force: true }),
	);
}
