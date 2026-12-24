import { readAttribution } from "../verify/attribution.js";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { commandHelp } from "../core/cli-help.js";
import type { CommandContext } from "../core/commands.js";
import { writeAtomic } from "../core/fs.js";
import { catFileBatch, git } from "../core/git.js";
import { message } from "../core/messages.js";
import { fail } from "../core/output.js";
import { loadPolicy } from "../policy/index.js";
import { healthAreaDefinitions } from "../policy/load.js";
import type { Selector } from "../policy/types.js";
import { fetchRecordsWithContinuity } from "../verify/records-reader.js";
import { durabilityView, emptyDurabilityState, reduceDurability } from "../verify/durability.js";
import { durabilityInputs, durabilityScopeHasHistory, readDurabilityHistory } from "../verify/durability-history.js";
import { localCampaignRows } from "../work/campaign.js";
import type { Board } from "../types/generated.js";
import { normalizeBoard, projectBoard, renderBoard } from "../views/board.js";
import type {
	BoardEventSnapshot,
	BoardSnapshot,
	BoardWorkSnapshot,
} from "../views/board-snapshot.js";
import {
	board,
	renderSpecsBoard,
	type SpecsBoard,
} from "../views/specs-board.js";

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function usageRef(): never {
	const words = message("TN-USAGE-REF", {});
	throw fail("TN-USAGE-REF", words.message, words.fix);
}

async function sinceCommit(ref: string, cwd: string): Promise<string> {
	let resolved: string;
	try {
		resolved = (
			await git(["rev-parse", "--verify", `${ref}^{commit}`], { cwd })
		).trim();
	} catch {
		return usageRef();
	}
	try {
		await git(["merge-base", "--is-ancestor", resolved, "HEAD"], { cwd });
	} catch {
		return usageRef();
	}
	return resolved;
}

async function recordsTip(cwd: string): Promise<string | null> {
	const result = await git(
		["rev-parse", "--verify", "--quiet", "refs/tenet/records"],
		{ cwd },
	).catch(() => "");
	return result.trim() || null;
}

async function fetchRecords(cwd: string): Promise<void> {
	try {
		await fetchRecordsWithContinuity(cwd);
	} catch (error) {
		const detail =
			error instanceof Error ? error.message.trim() : String(error);
		const words = message("TN-ENV-GIT-FAILED", {
			command: "git fetch origin refs/tenet/records",
			detail: detail || "unknown error",
		});
		throw fail("TN-ENV-GIT-FAILED", words.message, words.fix);
	}
}

function jsonValue(contents: Uint8Array | string, filename: string): unknown {
	try {
		return JSON.parse(
			typeof contents === "string"
				? contents
				: Buffer.from(contents).toString("utf8"),
		);
	} catch {
		const words = message("TN-SCHEMA", {
			path: filename,
			schema: "records",
			pointer: "",
		});
		throw {
			...fail("TN-SCHEMA", words.message, words.fix),
			file: filename,
		};
	}
}

function queueDecision(value: Record<string, unknown>): {
	request_id: string;
	work?: string;
	target?: string;
	decision_kind?: string;
	actor_eligible?: boolean;
	expires_at?: string;
} | null {
	const requestId = text(value.request_id) ?? text(value.id);
	if (!requestId) return null;
	const work = text(value.work);
	const target = text(value.target);
	const decisionKind = text(value.decision_kind);
	const expiresAt = text(value.expires_at);
	return {
		request_id: requestId,
		...(work ? { work } : {}),
		...(target ? { target } : {}),
		...(decisionKind ? { decision_kind: decisionKind } : {}),
		...(typeof value.actor_eligible === "boolean"
			? { actor_eligible: value.actor_eligible }
			: {}),
		...(expiresAt ? { expires_at: expiresAt } : {}),
	};
}

function snapshotSpecBoard(specification: SpecsBoard): BoardSnapshot {
	return {
		read: {
			main: specification.read.main,
			branches: [...specification.read.branches],
			records: specification.read.records,
		},
		specs: specification.specs.map((spec) => ({
			...spec,
			flags: [...spec.flags],
		})),
		pending_blessings: specification.pending_blessings.map((entry) => ({
			...entry,
			conflicts: [...entry.conflicts],
			open_questions: [...entry.open_questions],
		})),
		spec_debt: [...specification.spec_debt],
	};
}

async function readRecordsSnapshot(
	cwd: string,
	specification: SpecsBoard,
	expectedTip: string,
): Promise<BoardSnapshot> {
	const names = (
		await git(["ls-tree", "-r", "--name-only", expectedTip], { cwd, env: { GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" } })
	)
		.split(/\r?\n/)
		.filter(Boolean)
		.filter(
			(filename) =>
				filename.startsWith("board/") ||
				filename.startsWith("works/") ||
				filename.startsWith("attribution/") ||
				filename.startsWith("decisions/") ||
				filename.startsWith("observations/") ||
				filename.startsWith("proof/") ||
				filename.startsWith("rules/"),
		);
	const files = await catFileBatch(expectedTip, names, { cwd, env: { GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" } });
	const snapshot = snapshotSpecBoard(specification);
	const works = new Map<string, BoardWorkSnapshot>();
	const events: BoardEventSnapshot[] = [];
	const decisionQueue: NonNullable<BoardSnapshot["decision_queue"]> = [];
	const observations: NonNullable<BoardSnapshot["observations"]> = [];
	const alpha0Records: Record<string, unknown> = {};

	for (const [filename, contents] of files) {
		if (filename === "board/board.json") {
			const stored = jsonValue(contents, filename);
			if (record(stored)) {
				if (Array.isArray(stored.items)) {
					for (const item of stored.items) {
						const id = record(item) ? text(item.id) : undefined;
						if (id) works.set(id, item as BoardWorkSnapshot);
					}
				}
				if (Array.isArray(stored.works)) {
					for (const item of stored.works) {
						const id = record(item) ? text(item.id) : undefined;
						if (id) works.set(id, item as BoardWorkSnapshot);
					}
				}
				for (const key of [
					"decision_queue",
					"review_queue",
					"active_runs",
					"areas",
					"campaigns",
					"escalations",
					"conflicts",
					"modes",
					"trust_observation",
				] as const) {
					if (stored[key] !== undefined) {
						Reflect.set(snapshot, key, stored[key]);
					}
				}
				if (stored.policy && record(stored.policy)) {
					const policy: NonNullable<BoardSnapshot["policy"]> = {};
					if (typeof stored.policy.level === "string")
						policy.level = stored.policy.level;
					if (record(stored.policy.rules)) {
						const rules: NonNullable<BoardSnapshot["policy"]>["rules"] = {};
						for (const [rule, mode] of Object.entries(stored.policy.rules)) {
							if (mode === "observe" || mode === "advise" || mode === "enforce")
								rules[rule] = mode;
						}
						policy.rules = rules;
					}
					snapshot.policy = policy;
				}
				if (stored.flow_window_days !== undefined)
					Reflect.set(snapshot, "flow_window_days", stored.flow_window_days);
				if (stored.verified_outcomes !== undefined)
					Reflect.set(snapshot, "verified_outcomes", stored.verified_outcomes);
				if (stored.work_outcomes !== undefined)
					Reflect.set(snapshot, "work_outcomes", stored.work_outcomes);
			}
			continue;
		}
		if (filename.startsWith("proof/") || filename.startsWith("rules/")) {
			if (filename.endsWith(".jsonl")) {
				alpha0Records[filename] = Buffer.from(contents)
					.toString("utf8")
					.split(/\r?\n/)
					.filter(Boolean)
					.map((line) => jsonValue(line, filename));
			} else if (filename.startsWith("proof/") && filename.endsWith(".md")) {
				alpha0Records[filename] = Buffer.from(contents).toString("utf8");
			} else {
				alpha0Records[filename] = jsonValue(contents, filename);
			}
			continue;
		}
		if (filename.startsWith("attribution/")) {
			const commit = filename.slice("attribution/".length, -".json".length);
			const attribution = readAttribution(Buffer.from(contents).toString("utf8"), commit);
			if (attribution) snapshot.attributions = { ...snapshot.attributions, [commit]: attribution };
			continue;
		}
		const value = jsonValue(contents, filename);
		if (!record(value)) continue;
		if (filename.startsWith("works/") && filename.includes("/events/")) {
			const event = value as BoardEventSnapshot;
			if (typeof event.id === "string" && typeof event.work === "string") {
				events.push(event);
			}
			continue;
		}
		const workId = text(value.id);
		if (filename.startsWith("works/") && workId) {
			works.set(workId, value as BoardWorkSnapshot);
			continue;
		}
		if (filename.startsWith("decisions/requests/")) {
			const decision = queueDecision(value);
			if (decision) decisionQueue.push(decision);
			continue;
		}
		if (filename.startsWith("observations/")) {
			if (
				typeof value.kind === "string" &&
				(value.kind === "forge-observation" ||
					value.kind === "decision-observation")
			) {
				observations.push({
					...(value as NonNullable<BoardSnapshot["observations"]>[number]),
					id: path.posix.basename(filename, ".json"),
				});
			}
		}
	}

	for (const event of events) {
		const work = works.get(event.work) ?? { id: event.work };
		works.set(event.work, {
			...work,
			events: [...(work.events ?? []), event],
		});
	}
	const pullRequest = (work: string) => /^pr-[1-9]\d*$/.test(work);
	for (const filename of Object.keys(alpha0Records)) {
		const id = /^proof\/(pr-[1-9]\d*)\/.+\.json$/.exec(filename)?.[1];
		if (id && !works.has(id)) works.set(id, { id });
	}
	if ([...works.keys()].some(pullRequest)) {
		snapshot.findings = [{
			code: "TN-GATE-UNKNOWN", severity: "warning", rule: null, file: null, line: null,
			message: "Current pull-request proof is unknown. Stored proof is history without a trusted expected head.",
			fix: "Use a verification result bound to the repository, pull request and tested head.",
		}];
	}
	// The board has no independent current subject for an arbitrary pull request.
	// A prior card may identify historical work, but cannot establish current credit.
	snapshot.works = [...works.values()].map((work) => {
		if (!pullRequest(work.id)) return work;
		if (work.station === "close" && work.status === "done") {
			return { ...work, guarantee: "unavailable", next_actions: [] };
		}
		const { claims, ...history } = work;
		return {
			...history,
			guarantee: "unavailable",
			...(claims ? { claims: {
				applicable: claims.applicable, satisfied: [], waived: [], unsatisfied: claims.applicable,
			} } : {}),
		};
	});
	snapshot.events = events;
	if (decisionQueue.length > 0 || snapshot.decision_queue === undefined)
		snapshot.decision_queue = decisionQueue;
	snapshot.observations = observations;
	snapshot.alpha0_records = alpha0Records;
	snapshot.read = {
		main: specification.read.main,
		branches: [...specification.read.branches],
		records: expectedTip,
	};
	snapshot.records_ref_tip_expected = expectedTip;
	const actual = await recordsTip(cwd);
	snapshot.records_ref_tip_actual = actual;
	return snapshot;
}

async function changedPaths(
	cwd: string,
	resolvedSince: string,
	paths: string[],
): Promise<Set<string>> {
	if (paths.length === 0) return new Set();
	const output = await git(
		["diff", "--name-only", resolvedSince, "HEAD", "--", ...paths],
		{ cwd },
	);
	return new Set(output.split(/\r?\n/).filter(Boolean));
}

export async function changedRecordPaths(
	cwd: string,
	resolvedSince: string,
): Promise<Set<string>> {
	const recordsRef = (
		await git(["rev-parse", "--verify", "--quiet", "refs/tenet/records"], {
			cwd,
		}).catch(() => "")
	).trim();
	if (!recordsRef) return new Set();
	const boundary = (
		await git(["show", "-s", "--format=%ct", resolvedSince], { cwd })
	).trim();
	const baseline = (
		await git(
			[
				"rev-list",
				"--first-parent",
				"--before",
				`@${boundary}`,
				"-n",
				"1",
				recordsRef,
			],
			{ cwd },
		).catch(() => "")
	).trim();
	const output = baseline
		? await git(["diff", "--name-only", baseline, recordsRef], { cwd })
		: await git(["ls-tree", "-r", "--name-only", recordsRef], { cwd });
	return new Set(output.split(/\r?\n/).filter(Boolean));
}

export async function applySince(
	snapshot: BoardSnapshot,
	cwd: string,
	resolvedSince: string,
): Promise<void> {
	const specPaths = [
		...new Set((snapshot.specs ?? []).map(({ path }) => path)),
	];
	const changed = await changedPaths(cwd, resolvedSince, specPaths);
	const changedRecords = await changedRecordPaths(cwd, resolvedSince);
	snapshot.specs = (snapshot.specs ?? []).map((spec) => ({
		...spec,
		changed_since_rev: changedSince(spec) ?? changed.has(spec.path),
	}));
	markChangedRecords(snapshot, changedRecords);
}

export function markChangedRecords(
	snapshot: BoardSnapshot,
	changedRecords: ReadonlySet<string>,
): void {
	const changedWorkIds = new Set(
		[...changedRecords].flatMap((filename) => {
			const match = /^works\/([^/]+)\//.exec(filename);
			return match?.[1] ? [match[1]] : [];
		}),
	);
	const changedRequestIds = new Set(
		[...changedRecords].flatMap((filename) => {
			const match = /^decisions\/requests\/([^/]+)\.json$/.exec(filename);
			return match?.[1] ? [match[1], `sha256:${match[1]}`] : [];
		}),
	);
	snapshot.works = (snapshot.works ?? []).map((work) => {
		const changedWork =
			changedWorkIds.has(work.id) ||
			work.changed_since === true ||
			work.changed_since_rev === true;
		return {
			...work,
			changed_since: changedWork,
			changed_since_rev: changedWork,
		};
	});
	snapshot.decision_queue = (snapshot.decision_queue ?? []).map((row) =>
		typeof row === "string"
			? row
			: {
					...row,
					changed_since:
						row.changed_since === true ||
						row.changed_since_rev === true ||
						changedRequestIds.has(row.request_id),
					changed_since_rev:
						row.changed_since === true ||
						row.changed_since_rev === true ||
						changedRequestIds.has(row.request_id),
				},
	);
	const reviews = snapshot.review_queue ?? snapshot.reviews ?? [];
	const markedReviews = reviews.map((row) =>
		typeof row === "string"
			? row
			: {
					...row,
					changed_since:
						row.changed_since === true ||
						row.changed_since_rev === true ||
						changedWorkIds.has(row.work),
					changed_since_rev:
						row.changed_since === true ||
						row.changed_since_rev === true ||
						changedWorkIds.has(row.work),
				},
	);
	if (snapshot.review_queue) snapshot.review_queue = markedReviews;
	else snapshot.reviews = markedReviews;
}

function changedSince(value: {
	changed_since?: boolean;
	changed_since_rev?: boolean;
}): boolean | undefined {
	if (value.changed_since === true || value.changed_since_rev === true)
		return true;
	return value.changed_since === false || value.changed_since_rev === false
		? false
		: undefined;
}

async function openView(filename: string): Promise<void> {
	const program =
		process.platform === "win32"
			? "cmd"
			: process.platform === "darwin"
				? "open"
				: "xdg-open";
	const args =
		process.platform === "win32"
			? ["/c", "start", "", path.resolve(filename)]
			: [path.resolve(filename)];
	await new Promise<void>((resolve, reject) => {
		const child = spawn(program, args, {
			detached: true,
			stdio: "ignore",
			windowsHide: true,
		});
		child.once("error", reject);
		child.once("spawn", () => {
			child.unref();
			resolve();
		});
	});
}

export async function publishBoard(
	cwd: string,
	value: Board,
): Promise<["now.md", "now.html"]> {
	const rendered = renderBoard(value);
	await Promise.all([
		writeAtomic(path.join(cwd, "now.md"), rendered.markdown),
		writeAtomic(path.join(cwd, "now.html"), rendered.html),
	]);
	return ["now.md", "now.html"];
}

export const boardCommand = {
	...commandHelp.board,
	usage: "tenet board [--all] [--since <ref>] [--fetch] [--open] [--durability]",
	options: [
		...(commandHelp.board.options ?? []),
		{ flags: "--since <ref>", description: "Show records changed since a ref" },
		{ flags: "--fetch", description: "Fetch the records ref before reading" },
		{
			flags: "--open",
			description: "Publish now.md and now.html, then open it",
		},
		{ flags: "--durability", description: "Show 30-day durability cohorts and gaps" },
	],
	network: (options: CommandContext["options"]) => options["--fetch"] === true && options["--durability"] !== true,
	async run(context: CommandContext) {
		if (context.args.length > 0) {
			const words = message("TN-USAGE-BOARD", {
				command: "board",
				detail: "unexpected positional arguments",
			});
			throw fail("TN-USAGE-BOARD", words.message, words.fix);
		}
		const since = text(context.options["--since"]);
		if (context.options["--durability"] === true) {
			if (context.options["--fetch"] === true || context.options["--all"] === true || context.options["--since"] !== undefined || context.options["--open"] === true) {
				const words = message("TN-USAGE-BOARD", { command: "board", detail: "--durability cannot be combined with --fetch, --all, --since or --open" });
				throw fail("TN-USAGE-BOARD", words.message, words.fix);
			}
			let paths: Selector[] = [];
			try {
				const policy = await loadPolicy({ cwd: context.cwd });
				paths = [...healthAreaDefinitions(policy).values()].map((area) => area.paths);
			} catch (error) {
				if ((error as { code?: string }).code !== "TN-POLICY-MISSING") throw error;
			}
			const now = context.now().toISOString();
			let matched = false;
			let state = emptyDurabilityState();
			const inputs = paths.length ? await durabilityInputs(context.cwd) : { integrations: [], attribution: [] };
			if (paths.length) {
				state = await readDurabilityHistory({ cwd: context.cwd, asOf: now,
					evidenceCommits: [...inputs.integrations, ...inputs.attribution].map((item) => item.commit),
					paths, onMatch: () => { matched = true; } });
			} else {
				state.processed_head = await git(["rev-parse", "--verify", "--quiet", "HEAD"], { cwd: context.cwd }).then((value) => value.trim(), () => null);
			}
			const unavailable = paths.length > 0 && !Object.keys(state.commits).length &&
				state.gaps.some((gap) => gap.from_commit === null && gap.to_commit === state.processed_head && gap.path === null && gap.reason === "lineage-unavailable");
			const scopeHistory = !matched && paths.length && !unavailable ? await durabilityScopeHasHistory(context.cwd, paths) : matched;
			if (!paths.length) {
				state.gaps.push({ from_commit: null, to_commit: state.processed_head, path: null, reason: "lineage-unavailable", uncertain_lines: null });
			}
			const reduced = reduceDurability(state, inputs.integrations, inputs.attribution, now);
			const value = durabilityView(reduced, now);
			if (paths.length && !matched && !unavailable && scopeHistory !== true) {
				value.status = "incomplete";
				value.complete = false;
			}
			if (!matched) value.message = !paths.length ? "No paths are configured to measure." :
				unavailable || scopeHistory === null ? "History is incomplete; durability is unknown." :
				scopeHistory ? "No paths matched the project policy in this window." : "No paths matched the project policy.";
			if (context.json) return { result: value };
			if (!context.quiet) context.stdout.write(`Durability: ${value.status}\n${value.cohorts.length} cohort(s), ${value.gaps.length} gap(s)\n${value.unknown_author_commits} ${value.unknown_author_commits === 1 ? "commit has" : "commits have"} no known author.\n${value.message ? `${value.message}\n` : ""}`);
			return { value: null };
		}
		const resolvedSince = since
			? await sinceCommit(since, context.cwd)
			: undefined;
		const fetch = context.options["--fetch"] === true;
		const open = context.options["--open"] === true;
		const policy = await loadPolicy({ cwd: context.cwd });
		if (fetch) await fetchRecords(context.cwd);

		const now = context.now();
		const campaigns = await localCampaignRows(context.cwd, policy.paths.records);
		const specification = await board({
			cwd: context.cwd,
			all: context.options["--all"] === true,
			now,
		});
		const tip = await recordsTip(context.cwd);
		const full = tip !== null || fetch || open || since !== undefined || campaigns.length > 0;

		let value: SpecsBoard | Board = specification;
		let markdown: string | null = null;
		if (full) {
			const snapshot = tip
				? await readRecordsSnapshot(context.cwd, specification, tip)
				: snapshotSpecBoard(specification);
			if (campaigns.length) {
				const ids = new Set(campaigns.map(({ id }) => id));
				snapshot.campaigns = [...(snapshot.campaigns ?? []).filter((row) =>
					typeof row === "string" ? !ids.has(row) : typeof row.id !== "string" || !ids.has(row.id)), ...campaigns];
			}
			snapshot.repository = path.basename(context.cwd);
			const branch = (
				await git(["branch", "--show-current"], { cwd: context.cwd }).catch(
					() => "",
				)
			).trim();
			if (branch) snapshot.branch = branch;
			const revision = (
				await git(["rev-parse", "--short=7", "HEAD"], {
					cwd: context.cwd,
				}).catch(() => "")
			).trim();
			if (revision) snapshot.rev = revision;
			snapshot.level = snapshot.policy?.level ?? policy.level;
			if (resolvedSince) await applySince(snapshot, context.cwd, resolvedSince);
			value = normalizeBoard(projectBoard(snapshot, now, since));
			const rendered = renderBoard(value);
			markdown = rendered.markdown;
		}

		if (open) {
			if (!("schema_version" in value))
				throw new Error("Full board publication is unavailable");
			await publishBoard(context.cwd, value);
			await openView(path.join(context.cwd, "now.html"));
		}
		if (context.json) return { result: value };
		if (!context.quiet) {
			context.stdout.write(
				full && markdown ? markdown : renderSpecsBoard(specification),
			);
		}
		return { value: null };
	},
};

export default boardCommand;
