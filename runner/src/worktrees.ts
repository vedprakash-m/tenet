import type { Stats } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { commandErrorDetail, configError, RunnerError } from "./errors.js";
import { commandForge, type Forge } from "./forge.js";
import { canonicalPath, pathExists, safeSegment } from "./io.js";
import {
	activeReservationLogPaths,
	withReservationStateLock,
} from "./state.js";
import { git, githubCliEnvironmentError } from "./tools.js";
import type { WorkStartResult } from "./types.js";

export type WorktreeEntry = {
	path: string;
	head: string;
	branch: string | null;
};

/**
 * `git worktree` reads every registration of a repository and fails on one that another call is still writing, so
 * these calls run one at a time per repository, across runner processes. A claim left by a dead process is removed.
 */
async function gitWorktree(
	checkout: string,
	args: string[],
	allowFailure = false,
) {
	const common = (
		await git(checkout, ["rev-parse", "--git-common-dir"])
	).stdout.trim();
	return await withReservationStateLock(
		checkout,
		"git-worktree",
		async () => await git(checkout, ["worktree", ...args], allowFailure),
		{
			claims: path.resolve(checkout, common, "tenet-runner-claims"),
			waitMs: 10 * 60_000,
		},
	);
}

export async function listWorktrees(cwd: string): Promise<WorktreeEntry[]> {
	const result = await gitWorktree(cwd, ["list", "--porcelain"]);
	const entries: WorktreeEntry[] = [];
	let current: WorktreeEntry | null = null;
	for (const line of result.stdout.split(/\r?\n/)) {
		if (line.startsWith("worktree ")) {
			if (current) entries.push(current);
			current = { path: line.slice(9), head: "", branch: null };
		} else if (line.startsWith("HEAD ") && current) {
			current.head = line.slice(5);
		} else if (line.startsWith("branch ") && current) {
			current.branch = line.slice(7).replace(/^refs\/heads\//, "");
		}
	}
	if (current) entries.push(current);
	return entries;
}

export async function resolveBranch(
	cwd: string,
	work: string,
	forge: Forge = commandForge,
): Promise<string> {
	const match = /^pr-(\d+)$/.exec(work);
	if (match) {
		try {
			const branch = await forge.headForPullRequest({
				cwd,
				number: Number(match[1]),
			});
			if (branch) return branch;
		} catch (error) {
			if (error instanceof RunnerError && error.code.startsWith("TN-ENV-")) {
				throw error;
			}
			const environment = githubCliEnvironmentError(error);
			if (environment) throw environment;
			throw new RunnerError(
				"TN-WORK-STALE",
				`${work} could not be read from the forge: ${commandErrorDetail(error)}`,
				{
					exitCode: 4,
					fix: "Confirm the pull request, origin remote and gh authentication, then retry.",
				},
			);
		}
	}
	const result = await git(cwd, [
		"for-each-ref",
		"--format=%(refname:short)",
		"refs/heads",
		"refs/remotes/origin",
	]);
	const needle = `tenet/${work.toLowerCase()}-`;
	const branches = [
		...new Set(
			result.stdout
				.split(/\r?\n/)
				.map((line) => line.replace(/^origin\//, ""))
				.filter((line) => line.toLowerCase().startsWith(needle)),
		),
	];
	if (branches.length === 1) return branches[0] ?? "";
	if (branches.length > 1) {
		throw new RunnerError(
			"TN-USAGE-WORK",
			`${work} names more than one local or remote work branch.`,
			{
				exitCode: 2,
				fix: "Name the work by its full alias or remove the stale duplicate branch.",
			},
		);
	}
	throw new RunnerError("TN-USAGE-WORK", `No branch found for ${work}.`, {
		exitCode: 2,
		fix: "Pass a work alias or pr-<number> that exists.",
	});
}

export async function ensureWorktree(
	checkout: string,
	work: string,
	branch: string,
): Promise<{ path: string; waiting: WorkStartResult | null }> {
	const owned = path.join(
		checkout,
		".tenet",
		"runs",
		safeSegment(work),
		"worktree",
	);
	const entries = await listWorktrees(checkout);
	const holder = entries.find((entry) => entry.branch === branch);
	if (holder && canonicalPath(holder.path) !== canonicalPath(owned)) {
		return {
			path: holder.path,
			waiting: {
				work,
				state: "waiting-human",
				attempt: 0,
				code: "TN-RUNNER-BUSY",
			},
		};
	}
	await mkdir(path.dirname(owned), { recursive: true });
	const ownedEntry = entries.find(
		(entry) => canonicalPath(entry.path) === canonicalPath(owned),
	);
	if (ownedEntry && ownedEntry.branch !== branch) {
		return {
			path: owned,
			waiting: {
				work,
				state: "waiting-human",
				attempt: 0,
				code: "TN-RUNNER-BUSY",
			},
		};
	}
	if (!ownedEntry) {
		await gitWorktree(checkout, ["add", owned, branch]);
	}
	const packet = await git(
		owned,
		["ls-tree", "-r", "--name-only", "HEAD", "tenet/packets"],
		true,
	);
	if (
		!work.startsWith("pr-") &&
		!packet.stdout
			.toLowerCase()
			.includes(`/cp-${work.replace(/^CP-/i, "").toLowerCase()}-`)
	) {
		return {
			path: owned,
			waiting: {
				work,
				state: "waiting-human",
				attempt: 0,
				code: "TN-USAGE-WORK",
			},
		};
	}
	return { path: owned, waiting: null };
}

export async function newWorktree(
	checkout: string,
	base: string,
	directory = path.join(
		checkout,
		".tenet",
		"runs",
		"new",
		`${process.pid}-${Date.now()}`,
		"worktree",
	),
): Promise<string> {
	const creationRoot = path.resolve(checkout, ".tenet", "runs", "new");
	const resolved = path.resolve(directory);
	if (
		resolved !== creationRoot &&
		!resolved.startsWith(`${creationRoot}${path.sep}`)
	) {
		throw configError(
			directory,
			"new-work worktree path escaped .tenet/runs/new",
		);
	}
	if (await registeredWorktree(directory)) return directory;
	await gitWorktree(checkout, ["remove", "--force", directory], true);
	await rm(directory, { recursive: true, force: true });
	await mkdir(path.dirname(directory), { recursive: true });
	try {
		await gitWorktree(checkout, ["add", "--detach", directory, base]);
	} catch (error) {
		await gitWorktree(checkout, ["remove", "--force", directory], true);
		await rm(directory, { recursive: true, force: true });
		throw error;
	}
	return directory;
}

export async function registeredWorktree(
	directory: string,
	expectedBranch?: string,
): Promise<boolean> {
	if (!(await pathExists(directory))) return false;
	const result = await git(directory, ["rev-parse", "--show-toplevel"], true);
	if (
		result.code !== 0 ||
		canonicalPath(result.stdout.trim()) !== canonicalPath(directory)
	) {
		return false;
	}
	if (!expectedBranch) return true;
	const branch = await git(
		directory,
		["symbolic-ref", "--quiet", "--short", "HEAD"],
		true,
	);
	return branch.code === 0 && branch.stdout.trim() === expectedBranch;
}

export async function moveWorktree(
	checkout: string,
	oldPath: string,
	work: string,
): Promise<string> {
	const target = path.join(
		checkout,
		".tenet",
		"runs",
		safeSegment(work),
		"worktree",
	);
	await mkdir(path.dirname(target), { recursive: true });
	await gitWorktree(checkout, ["move", oldPath, target]);
	return target;
}

export async function pruneLogs(
	checkout: string,
	livePaths: Set<string>,
	now = Date.now(),
): Promise<void> {
	const active = await activeReservationLogPaths(checkout);
	await pruneLogsUnlocked(checkout, new Set([...livePaths, ...active]), now);
}

async function pruneLogsUnlocked(
	checkout: string,
	livePaths: Set<string>,
	now: number,
): Promise<void> {
	const runs = path.join(checkout, ".tenet", "runs");
	let works: string[];
	try {
		works = await readdir(runs);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw error;
	}
	for (const work of works) {
		const logs = path.join(runs, work, "logs");
		let entries: string[];
		try {
			entries = await readdir(logs);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw error;
		}
		if (livePaths.has(path.resolve(logs))) continue;
		for (const name of entries) {
			if (!name.endsWith(".log")) continue;
			const filename = path.join(logs, name);
			let stats: Stats;
			try {
				stats = await import("node:fs/promises").then((fs) =>
					fs.stat(filename),
				);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
				throw error;
			}
			if (now - stats.mtimeMs > 14 * 24 * 60 * 60 * 1000) {
				if (!path.resolve(filename).startsWith(path.resolve(logs) + path.sep)) {
					throw configError(filename, "log path escaped .tenet/runs");
				}
				await rm(filename, { force: true });
			}
		}
	}
}

export function resultPath(value: string): string {
	const receipt = parseOutputReceipt(value);
	if (!receipt) {
		throw configError(value, "adapter output must be <path>@sha256:<hex>");
	}
	return receipt.path;
}

export type OutputReceipt = { path: string; digest: string };

export function parseOutputReceipt(value: string): OutputReceipt | undefined {
	const hashed = /^(.*)@sha256:([0-9a-f]{64})$/.exec(value);
	if (hashed?.[1] && hashed[2]) {
		return { path: hashed[1], digest: hashed[2] };
	}
	return undefined;
}
