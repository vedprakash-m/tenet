import { attributionShares } from "../verify/attribution.js";
import type { Finding } from "../core/output.js";
import { message } from "../core/messages.js";
import type { Board } from "../types/generated.js";
import type {
	BoardEventSnapshot,
	BoardOutcomeSnapshot,
	BoardSnapshot,
	BoardWorkSnapshot,
} from "./board-snapshot.js";
import { campaignFields, campaignLine } from "./campaign.js";

type BoardItem = NonNullable<Board["items"]>[number];
type DecisionQueueItem = Exclude<
	NonNullable<Board["decision_queue"]>[number],
	string
>;
type ReviewQueueItem = Exclude<
	NonNullable<Board["review_queue"]>[number],
	string
>;
type ActiveRun = Exclude<NonNullable<Board["active_runs"]>[number], string>;
type Friction = NonNullable<Board["friction"]>[number];
type BoardFlow = NonNullable<Board["flow"]>;

type RenderMetadata = {
	repository: string;
	branch: string | null;
	revision: string | null;
	level: string;
};

const day = 24 * 60 * 60 * 1000;

function asTime(value: Date | string): Date {
	const parsed = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(parsed.getTime())) throw new RangeError("Invalid board as-of time");
	return parsed;
}

function iso(value: Date): string {
	return value.toISOString().replace(".000Z", "Z");
}

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function strings(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((member): member is string => typeof member === "string")
		: [];
}

function oneDecimal(value: number): number {
	return Math.round((value + Number.EPSILON) * 10) / 10;
}

function finding(
	code:
		| "TN-EV-CYCLE"
		| "TN-EV-DUP"
		| "TN-EV-ORPHAN"
		| "TN-EV-RESOLVE"
		| "TN-RECORD-TIP",
	values: Record<string, string>,
): Finding {
	const words = message(code, values);
	return {
		code,
		severity:
			code === "TN-EV-ORPHAN" || code === "TN-RECORD-TIP"
				? "warning"
				: "error",
		rule: null,
		file: null,
		line: null,
		...words,
	};
}

function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	if (!record(value)) return JSON.stringify(value) ?? "null";
	return `{${Object.keys(value)
		.sort()
		.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
		.join(",")}}`;
}

function distinctEvents(events: BoardEventSnapshot[]): {
	events: BoardEventSnapshot[];
	duplicates: string[];
} {
	const byId = new Map<string, BoardEventSnapshot[]>();
	for (const event of events) byId.set(event.id, [...(byId.get(event.id) ?? []), event]);
	const accepted: BoardEventSnapshot[] = [];
	const duplicates: string[] = [];
	for (const [id, candidates] of byId) {
		const values = new Set(candidates.map(canonical));
		if (values.size === 1) {
			const first = candidates[0];
			if (first) accepted.push(first);
		} else {
			duplicates.push(id);
		}
	}
	accepted.sort((left, right) =>
		(left.time ?? left.at ?? "").localeCompare(right.time ?? right.at ?? "") ||
		left.id.localeCompare(right.id),
	);
	return { events: accepted, duplicates };
}

function eventData(event: BoardEventSnapshot): Record<string, unknown> {
	return record(event.data) ? event.data : {};
}

function lane(value: unknown): BoardItem["lane"] {
	return value === "express" ||
		value === "quick" ||
		value === "careful" ||
		value === "deep"
		? value
		: "careful";
}

function normalizedCost(value: BoardWorkSnapshot["cost"] | BoardWorkSnapshot["run_cost"]): BoardItem["cost"] {
	const source = value?.source;
	const amount = value?.amount ?? value?.value;
	return {
		amount: typeof amount === "number" && Number.isFinite(amount) ? amount : null,
		unit: typeof value?.unit === "string" ? value.unit : null,
		status:
			value?.status === "known" || value?.status === "estimated"
				? value.status
				: "unavailable",
		source: typeof source === "string" ? source : null,
	};
}

function directClaims(work: BoardWorkSnapshot): BoardItem["claims"] {
	return {
		applicable: strings(work.claims?.applicable),
		satisfied: strings(work.claims?.satisfied),
		waived: strings(work.claims?.waived),
		unsatisfied: strings(work.claims?.unsatisfied),
	};
}

function reducedState(work: BoardWorkSnapshot, now: Date): BoardWorkSnapshot["reduced"] {
	if (work.reduced) return work.reduced;
	return compatibilityReduce(work, now);
}

// Standalone raw-event fixtures predate the CP-0007 integration boundary. This
// adapter emits the CP-0007 output shape; integrated snapshots supply `reduced`.
function compatibilityReduce(
	work: BoardWorkSnapshot,
	now: Date,
): BoardWorkSnapshot["reduced"] {
	const distinct = distinctEvents(work.events ?? []);
	const events = distinct.events;
	const nodes = new Map(events.map((event) => [event.id, event]));
	const ordered: BoardEventSnapshot[] = [];
	const held = new Set<string>();
	const reducerFindings: Finding[] = distinct.duplicates.map((id) =>
		finding("TN-EV-DUP", { id }),
	);
	const children = new Map<string, string[]>();
	for (const event of events) {
		for (const predecessor of event.prev ?? []) {
			const values = children.get(predecessor) ?? [];
			values.push(event.id);
			children.set(predecessor, values);
		}
	}
	const missing = events.filter((event) =>
		(event.prev ?? []).some((predecessor) => !nodes.has(predecessor)),
	);
	for (const event of missing) {
		held.add(event.id);
		const predecessor = (event.prev ?? []).find((id) => !nodes.has(id));
		if (predecessor)
			reducerFindings.push(finding("TN-EV-ORPHAN", { id: event.id, prev: predecessor }));
	}

	const visiting = new Set<string>();
	const visited = new Set<string>();
	const cycle = new Set<string>();
	const visit = (id: string, path: string[]): void => {
		if (visiting.has(id)) {
			const start = path.indexOf(id);
			for (const member of path.slice(Math.max(start, 0))) cycle.add(member);
			return;
		}
		if (visited.has(id)) return;
		visiting.add(id);
		const event = nodes.get(id);
		const nextPath = [...path, id];
		for (const predecessor of event?.prev ?? []) {
			if (nodes.has(predecessor)) visit(predecessor, nextPath);
		}
		visiting.delete(id);
		visited.add(id);
	};
	for (const id of nodes.keys()) visit(id, []);
	for (const id of cycle) held.add(id);
	if (cycle.size > 0) {
		const first = [...cycle].sort()[0];
		if (first) reducerFindings.push(finding("TN-EV-CYCLE", { id: first }));
	}
	const queue = [...held];
	for (let index = 0; index < queue.length; index += 1) {
		const id = queue[index];
		if (!id) continue;
		for (const child of children.get(id) ?? []) {
			if (held.has(child)) continue;
			held.add(child);
			queue.push(child);
		}
	}

	const remaining = events.filter((event) => !held.has(event.id));
	while (ordered.length < remaining.length) {
		const ready = remaining
			.filter(
				(event) =>
					!ordered.some(({ id }) => id === event.id) &&
					(event.prev ?? []).every((predecessor) =>
						ordered.some(({ id }) => id === predecessor),
					),
			)
			.sort((left, right) => left.id.localeCompare(right.id));
		const next = ready[0];
		if (!next) break;
		ordered.push(next);
	}

	const creations = ordered.filter(
		(event) =>
			event.type === "work.created" &&
			(event.prev ?? []).length === 0 &&
			typeof eventData(event).station === "string",
	);
	const creation = creations.length === 1 ? creations[0] : undefined;
	const reaches = (ancestor: string, descendant: BoardEventSnapshot): boolean => {
		const pending = [...(descendant.prev ?? [])];
		const seen = new Set<string>();
		while (pending.length > 0) {
			const id = pending.pop();
			if (!id || seen.has(id)) continue;
			if (id === ancestor) return true;
			seen.add(id);
			pending.push(...(nodes.get(id)?.prev ?? []));
		}
		return false;
	};
	const tentativeMoves: NonNullable<BoardWorkSnapshot["reduced"]>["tentative_moves"] =
		[];
	type Edit = { event: BoardEventSnapshot; changes: [string, unknown][] };
	const changesFor = (event: BoardEventSnapshot): [string, unknown][] => {
		const data = eventData(event);
		if (event.type === "work.created" || event.type === "work.changed")
			return Object.entries(data);
		if (event.type === "work.moved") {
			return data.tentative === true || typeof data.station !== "string"
				? []
				: [["station", data.station]];
		}
		if (event.type === "work.status" && typeof data.status === "string")
			return [["status", data.status]];
		if (event.type === "work.closed") {
			return [
				...(typeof data.endpoint === "string"
					? [["endpoint", data.endpoint] as [string, unknown]]
					: []),
				...(typeof data.station === "string"
					? [["station", data.station] as [string, unknown]]
					: []),
			];
		}
		return [];
	};
	const heads = (edits: Edit[]): Map<string, Edit[]> => {
		const result = new Map<string, Edit[]>();
		for (const edit of edits) {
			for (const [key] of edit.changes) {
				result.set(
					key,
					[...(result.get(key) ?? []).filter((head) =>
						!reaches(head.event.id, edit.event),
					), edit],
				);
			}
		}
		return result;
	};
	const conflictsFor = (edits: Edit[]): string[][] => {
		const groups = new Map<string, Set<string>>();
		for (const [field, values] of heads(edits)) {
			for (let left = 0; left < values.length; left += 1) {
				for (let right = left + 1; right < values.length; right += 1) {
					const a = values[left];
					const b = values[right];
					if (!a || !b) continue;
					const aValue = a.changes.find(([key]) => key === field)?.[1];
					const bValue = b.changes.find(([key]) => key === field)?.[1];
					if (
						a.event.type === "work.closed" ||
						b.event.type === "work.closed" ||
						canonical(aValue) !== canonical(bValue)
					) {
						const aPeers = groups.get(a.event.id) ?? new Set<string>();
						const bPeers = groups.get(b.event.id) ?? new Set<string>();
						aPeers.add(b.event.id);
						bPeers.add(a.event.id);
						groups.set(a.event.id, aPeers);
						groups.set(b.event.id, bPeers);
					}
				}
			}
		}
		const components: string[][] = [];
		const visited = new Set<string>();
		for (const id of groups.keys()) {
			if (visited.has(id)) continue;
			const pending = [id];
			const component: string[] = [];
			while (pending.length > 0) {
				const member = pending.pop();
				if (!member || visited.has(member)) continue;
				visited.add(member);
				component.push(member);
				pending.push(...(groups.get(member) ?? []));
			}
			components.push(component.sort());
		}
		return components.sort((left, right) =>
			(left[0] ?? "").localeCompare(right[0] ?? ""),
		);
	};

	const edits: Edit[] = [];
	const byId = new Map<string, Edit>();
	const applied: string[] = [];
	if (creation) {
		for (const event of ordered) {
			if (event.type === "work.created" && event.id !== creation.id) continue;
			const data = eventData(event);
			if (
				event.type === "work.moved" &&
				data.tentative === true &&
				typeof data.station === "string"
			) {
				const time = event.time ?? event.at;
				const started = Date.parse(time ?? "");
				const deadline = new Date(
					started +
						(typeof data.pending_hours === "number" ? data.pending_hours : 24) *
							3_600_000,
				);
				tentativeMoves.push({
					event_id: event.id,
					station: data.station,
					time: time ?? iso(now),
					deadline: deadline.toISOString().replace(".000Z", "Z"),
					status: now.getTime() >= deadline.getTime()
						? "unjustified"
						: "tentative",
				});
			}
			let changes = changesFor(event);
			if (event.type === "decision.made" && data.kind === "resolve") {
				const keep = typeof data.keep === "string" ? data.keep : "";
				const group = conflictsFor(edits).find((heads) =>
					heads.includes(keep),
				);
				const retained = byId.get(keep);
				if (
					!group ||
					!retained ||
					!group.every((id) => (event.prev ?? []).includes(id))
				) {
					held.add(event.id);
					reducerFindings.push(finding("TN-EV-RESOLVE", { id: event.id }));
					continue;
				}
				changes = retained.changes;
			}
			if (changes.length > 0) {
				const edit = { event, changes };
				edits.push(edit);
				byId.set(event.id, edit);
			}
			applied.push(event.id);
		}
	}
	const conflicts = conflictsFor(edits);
	const blocked = new Set(conflicts.flat());
	const state: Record<string, unknown> =
		typeof work.station === "string" ? { station: work.station } : {};
	for (const edit of edits) {
		if (blocked.has(edit.event.id)) continue;
		Object.assign(state, Object.fromEntries(edit.changes));
	}
	const finalized = applied.filter((id) => !blocked.has(id));
	reducerFindings.sort((left, right) => left.code.localeCompare(right.code));
	return {
		state: creation ? state : null,
		justified_station:
			typeof state.station === "string" ? state.station : null,
		tentative_moves: tentativeMoves,
		conflicts,
		findings: reducerFindings,
		applied: finalized,
		held: [...held].sort(),
	};
}

function eventState(
	work: BoardWorkSnapshot,
	now: Date,
): {
	item: BoardItem;
	conflicts: string[][];
	duplicates: string[];
	findings: Finding[];
} {
	const reduced = reducedState(work, now);
	const state = reduced?.state ?? {};
	const pending = reduced?.tentative_moves.filter(
		(move) =>
			move.status === "tentative" && Date.parse(move.deadline) > now.getTime(),
	);
	const latestPending = pending?.at(-1);
	const expiredMove = reduced?.tentative_moves.some(
		(move) =>
			move.status === "unjustified" ||
			(move.status === "tentative" && Date.parse(move.deadline) <= now.getTime()),
	);
	const station =
		latestPending?.station ??
		(expiredMove && typeof reduced?.justified_station === "string"
			? reduced.justified_station
			: null) ??
		(typeof state.station === "string" ? state.station : work.station) ??
		(typeof reduced?.justified_station === "string"
			? reduced.justified_station
			: "intake");
	const title =
		typeof work.title === "string"
			? work.title
			: typeof state.title === "string"
				? state.title
				: work.id;
	const item: BoardItem = {
		id: work.id,
		title,
		lane: lane(work.lane ?? state.lane),
		station,
		status: work.status ?? "active",
		branch: work.branch ?? null,
		age: work.age ?? null,
		depends_on: work.depends_on ?? [],
		replay:
			typeof work.replay === "string" ||
			work.replay === null ||
			record(work.replay)
				? work.replay
				: null,
		lease: work.lease ?? null,
		next_actions: work.next_actions ?? [],
		claims: directClaims(work),
		guarantee: work.guarantee ?? work.guarantee_basis ?? null,
		cost: normalizedCost(work.cost ?? work.run_cost),
		justified_station: work.justified_station ?? reduced?.justified_station ?? null,
		tentative: work.tentative ?? Boolean(latestPending),
		self_accepted: work.self_accepted ?? false,
		...(work.changed_since !== undefined || work.changed_since_rev !== undefined
			? { changed_since: work.changed_since ?? work.changed_since_rev ?? false }
			: {}),
	};
	return {
		item,
		conflicts: reduced?.conflicts ?? [],
		duplicates: (reduced?.findings ?? [])
			.filter((entry) => entry.code === "TN-EV-DUP")
			.flatMap((entry) => {
				const id = /event ID ([^ ]+)/.exec(String(entry.message ?? ""));
				return id?.[1] ? [id[1]] : [];
			}),
		findings: (reduced?.findings ?? []).filter(
			(entry): entry is Finding => snapshotFindings({ findings: [entry] }).length > 0,
		),
	};
}

function trustStatus(snapshot: BoardSnapshot, now: Date): NonNullable<Board["trust"]> {
	const observation = snapshot.trust_observation;
	if (!observation) return { status: "unavailable" };
	const observed = observation.observed_at
		? Date.parse(observation.observed_at)
		: Number.NaN;
	const fresh = Number.isFinite(observed) && now.getTime() - observed <= 7 * day;
	const enforced =
		fresh &&
		observation.merge_requires_status === true &&
		observation.branch_protection_enforced === true;
	return {
		status: enforced ? "enforced*" : "detected",
		...(observation.observed_at ? { observed_at: observation.observed_at } : {}),
	};
}

function decisionQueue(
	value: BoardSnapshot["decision_queue"],
): Array<DecisionQueueItem | string> {
	return (value ?? []).map((entry) =>
		typeof entry === "string"
			? entry
			: {
					request_id: entry.request_id,
					...(entry.work === undefined ? {} : { work: entry.work }),
					...(entry.target === undefined ? {} : { target: entry.target }),
					...(entry.decision_kind === undefined
						? {}
						: { decision_kind: entry.decision_kind }),
					...(entry.actor_eligible === undefined
						? {}
						: { actor_eligible: entry.actor_eligible }),
					...(entry.expires_at === undefined
						? {}
						: { expires_at: entry.expires_at }),
					...(entry.changed_since === undefined
						? {}
						: { changed_since: entry.changed_since }),
					...(entry.changed_since_rev === undefined
						? {}
						: { changed_since_rev: entry.changed_since_rev }),
				},
	);
}

function reviewQueue(
	value: BoardSnapshot["review_queue"] | BoardSnapshot["reviews"],
): Array<ReviewQueueItem | string> {
	return (value ?? []).map((entry) =>
		typeof entry === "string"
			? entry
			: {
					work: entry.work,
					...(entry.judge === undefined ? {} : { judge: entry.judge }),
					...(entry.round === undefined ? {} : { round: entry.round }),
					...(entry.status === undefined ? {} : { status: entry.status }),
					...(entry.requires_human === undefined
						? {}
						: { requires_human: entry.requires_human }),
					...(entry.changed_since === undefined
						? {}
						: { changed_since: entry.changed_since }),
					...(entry.changed_since_rev === undefined
						? {}
						: { changed_since_rev: entry.changed_since_rev }),
				},
	);
}

function activeRuns(value: BoardSnapshot["active_runs"]): Array<ActiveRun | string> {
	return (value ?? []).map((entry) =>
		typeof entry === "string"
			? entry
			: {
					work: entry.work,
					...(entry.station === undefined ? {} : { station: entry.station }),
					...(entry.step === undefined ? {} : { step: entry.step }),
					...(entry.attempt === undefined ? {} : { attempt: entry.attempt }),
					...(entry.adapter === undefined ? {} : { adapter: entry.adapter }),
					...(entry.started_at === undefined
						? {}
						: { started_at: entry.started_at }),
				},
	);
}

function ruleEvents(snapshot: BoardSnapshot): NonNullable<BoardSnapshot["rule_events"]> {
	const result = [...(snapshot.rule_events ?? [])];
	for (const [filename, raw] of Object.entries(snapshot.alpha0_records ?? {})) {
		if (!filename.startsWith("rules/")) continue;
		const rows = Array.isArray(raw)
			? raw
			: typeof raw === "string"
				? raw
						.split(/\r?\n/)
						.filter(Boolean)
						.map((line) => {
							try {
								return JSON.parse(line);
							} catch {
								return null;
							}
						})
				: [];
		for (const row of rows) {
			if (!record(row) || typeof row.rule !== "string") continue;
			result.push({
				rule: row.rule,
				...(row.mode === "observe" ||
				row.mode === "advise" ||
				row.mode === "enforce"
					? { mode: row.mode }
					: {}),
				...(typeof row.would_block === "boolean"
					? { would_block: row.would_block }
					: {}),
				...(typeof row.pr === "string" || typeof row.pr === "number"
					? { pr: row.pr }
					: {}),
			});
		}
	}
	return result;
}

function friction(snapshot: BoardSnapshot): Friction[] {
	const grouped = new Map<
		string,
		{
			refusals: number;
			overrides: number;
			waivers: number;
			notUseful: number;
			total: number;
			falseBlocks: number;
			changes: Set<string | number>;
		}
	>();
	for (const event of ruleEvents(snapshot)) {
		const row = grouped.get(event.rule) ?? {
			refusals: 0,
			overrides: 0,
			waivers: 0,
			notUseful: 0,
			total: 0,
			falseBlocks: 0,
			changes: new Set<string | number>(),
		};
		row.total += 1;
		if (event.refused === true || event.would_block === true) row.refusals += 1;
		if (event.overridden === true) row.overrides += 1;
		if (event.waived === true) row.waivers += 1;
		if (event.not_useful === true) row.notUseful += 1;
		if (event.false_block === true) row.falseBlocks += 1;
		if (event.pr !== undefined) row.changes.add(event.pr);
		grouped.set(event.rule, row);
	}

	const floors = new Map<string, { changes: number; findings: number }>();
	for (const stats of snapshot.rule_stats ?? []) {
		const current = grouped.get(stats.rule) ?? {
			refusals: 0,
			overrides: 0,
			waivers: 0,
			notUseful: 0,
			total: 0,
			falseBlocks: 0,
			changes: new Set<string | number>(),
		};
		grouped.set(stats.rule, {
			...current,
			refusals: stats.refusals ?? current.refusals,
			overrides: stats.overrides ?? current.overrides,
			waivers: stats.waivers ?? current.waivers,
			notUseful: stats.not_useful ?? current.notUseful,
			total: stats.total_checks ?? current.total,
			falseBlocks: stats.false_blocks ?? current.falseBlocks,
		});
		floors.set(stats.rule, {
			changes: stats.changes ?? current.changes.size,
			findings: stats.findings ?? current.notUseful,
		});
	}

	return [...grouped.entries()]
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([rule, row]) => {
			const floor = floors.get(rule) ?? {
				changes: row.changes.size,
				findings: row.notUseful,
			};
			const enough = floor.changes >= 20 || floor.findings >= 10;
			const notUsefulPct =
				row.total === 0 ? 0 : oneDecimal((row.notUseful / row.total) * 100);
			const falseBlocksPer100 =
				row.total === 0 ? 0 : oneDecimal((row.falseBlocks / row.total) * 100);
			return {
				rule,
				refusals: row.refusals,
				overrides: row.overrides,
				waivers: row.waivers,
				not_useful: row.notUseful,
				total_checks: row.total,
				not_useful_pct: notUsefulPct,
				false_blocks: row.falseBlocks,
				false_blocks_per_100: falseBlocksPer100,
				flagged_for_demotion:
					enough && (notUsefulPct > 10 || falseBlocksPer100 > 2),
			};
		});
}

function modes(snapshot: BoardSnapshot): NonNullable<Board["modes"]> {
	const result: NonNullable<Board["modes"]> = { ...(snapshot.policy?.rules ?? {}) };
	for (const event of ruleEvents(snapshot)) {
		if (event.mode) result[event.rule] = event.mode;
	}
	return { ...result, ...(snapshot.modes ?? {}) };
}

function outcomeClaimsSatisfied(outcome: BoardOutcomeSnapshot): boolean {
	if (record(outcome.claims)) return outcome.claims.all_satisfied === true;
	if (outcome.claims !== undefined || outcome.signed !== undefined || outcome.tested_commit !== undefined) return false;
	// Older board rows can omit claims and still carry their recorded historical endpoint.
	if (outcome.all_claims_satisfied === false || outcome.claims_satisfied === false) return false;
	if (outcome.all_claims_satisfied === true || outcome.claims_satisfied === true) return true;
	return outcome.lane !== "quick" || !/^pr-[1-9]\d*$/.test(String(outcome.work ?? ""));
}

function outcomeEnd(outcome: BoardOutcomeSnapshot, verified = true): Date | null {
	if (
		verified &&
		((outcome.endpoint !== "checked" && outcome.endpoint !== "integrated") || !outcomeClaimsSatisfied(outcome))
	)
		return null;
	const raw = outcome.verified_at;
	if (!raw) return null;
	const parsed = new Date(raw);
	return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function nearestRank(samples: number[], percentile: number): number | null {
	if (samples.length === 0) return null;
	const sorted = [...samples].sort((left, right) => left - right);
	const selected = sorted[Math.ceil(percentile * sorted.length) - 1];
	return selected === undefined ? null : oneDecimal(selected);
}

function meanMetric(samples: number[], unit: string) {
	return {
		median: {
			value: nearestRank(samples, 0.5),
			unit,
			sample_size: samples.length,
		},
		p85: {
			value: nearestRank(samples, 0.85),
			unit,
			sample_size: samples.length,
		},
	};
}

function decisionWaitSamples(
	snapshot: BoardSnapshot,
	outcomes: readonly BoardOutcomeSnapshot[],
	start: number,
	asOf: number,
): number[] {
	const records = [...(snapshot.decisions ?? []), ...(snapshot.cp0049_decisions ?? [])];
	const waits: number[] = [];
	const requests = new Map<string, { presented: number[]; accepted: number[] }>();
	for (const record of records) {
		const request =
			typeof record.request_id === "string"
				? record.request_id
				: typeof record.id === "string"
					? record.id
					: null;
		if (!request) continue;
		const row = requests.get(request) ?? { presented: [], accepted: [] };
		const presented = record.presented_at ?? record.presentation_at;
		if (typeof presented === "string") {
			const at = Date.parse(presented);
			if (Number.isFinite(at)) row.presented.push(at);
		}
		if (record.accepted === true || record.status === "accepted") {
			const accepted =
				record.accepted_answer_at ??
				record.answered_at ??
				record.accepted_at ??
				record.recorded_at;
			if (typeof accepted === "string") {
				const at = Date.parse(accepted);
				if (Number.isFinite(at)) row.accepted.push(at);
			}
		}
		requests.set(request, row);
	}
	for (const row of requests.values()) {
		row.presented.sort((left, right) => left - right);
		for (const accepted of row.accepted.sort((left, right) => left - right)) {
			if (accepted < start || accepted >= asOf) continue;
			const presented = row.presented.find((at) => at <= accepted);
			if (presented !== undefined) {
				waits.push((accepted - presented) / 3_600_000);
				break;
			}
		}
	}
	for (const outcome of outcomes) {
		const accepted = outcome.accepted_answer_at ?? outcome.decided_at;
		const acceptedAt = accepted ? Date.parse(accepted) : Number.NaN;
		if (
			typeof outcome.decision_wait_hours === "number" &&
			outcome.decision_wait_hours >= 0 &&
			Number.isFinite(acceptedAt) &&
			acceptedAt >= start &&
			acceptedAt < asOf
		) {
			waits.push(outcome.decision_wait_hours);
		}
	}
	return waits;
}

function inWindowEscapeCount(
	outcomes: readonly BoardOutcomeSnapshot[],
	preselectedFrom: number,
	start: number,
	asOf: number,
): { count: number; sampleSize: number } {
	const adjudicated = new Map<string, { at: number; confirmed: boolean }>();
	for (const [index, outcome] of outcomes.entries()) {
		const work = outcome.work ?? `@outcome-${index}`;
		const inWindow = (outcome.escapes ?? [])
			.map((escapeRecord) => ({
				...escapeRecord,
				time: Date.parse(escapeRecord.at),
			}))
			.filter(
				(escapeRecord) =>
					Number.isFinite(escapeRecord.time) &&
					escapeRecord.time >= start &&
					escapeRecord.time < asOf,
			)
			.sort((left, right) => left.time - right.time);
		const latest = inWindow.at(-1);
		const summaryAt =
			outcome.escape_at ??
			outcome.adjudicated_at ??
			(index >= preselectedFrom
				? outcome.verified_at ?? outcome.decided_at
				: undefined);
		const summaryTime = summaryAt ? Date.parse(summaryAt) : Number.NaN;
		const candidates = latest
			? [{ time: latest.time, confirmed: latest.confirmed }]
			: [];
		if (
			typeof outcome.escaped === "boolean" &&
			Number.isFinite(summaryTime) &&
			summaryTime >= start &&
			summaryTime < asOf
		) {
			candidates.push({ time: summaryTime, confirmed: outcome.escaped });
		}
		const selected = candidates
			.sort((left, right) => left.time - right.time)
			.at(-1);
		if (!selected) continue;
		const previous = adjudicated.get(work);
		const adjudication = { at: selected.time, confirmed: selected.confirmed };
		if (!previous || adjudication.at > previous.at)
			adjudicated.set(work, adjudication);
	}
	return {
		count: [...adjudicated.values()].filter(({ confirmed }) => confirmed).length,
		sampleSize: adjudicated.size,
	};
}

function flow(snapshot: BoardSnapshot, asOf: Date): BoardFlow {
	const windowDays = snapshot.flow_window_days ?? 30;
	const start = asOf.getTime() - windowDays * day;
	const byWork = new Map<string, { outcome: BoardOutcomeSnapshot; end: Date }>();
	const strictOutcomes = snapshot.work_outcomes ?? [];
	const preselectedOutcomes = snapshot.verified_outcomes ?? [];
	const outcomes = [...strictOutcomes, ...preselectedOutcomes];
	for (const [index, outcome] of outcomes.entries()) {
		const isPreselected = index >= strictOutcomes.length;
		const verifiedAt = outcome.verified_at ?? outcome.decided_at;
		const normalized: BoardOutcomeSnapshot =
			isPreselected
				? {
						...outcome,
						endpoint: outcome.endpoint ?? "checked",
						...(verifiedAt ? { verified_at: verifiedAt } : {}),
					}
				: outcome;
		const end = outcomeEnd(normalized);
		if (!end || end.getTime() < start || end.getTime() >= asOf.getTime()) continue;
		const key = outcome.work ?? `@outcome-${index}`;
		const previous = byWork.get(key);
		if (!previous || end.getTime() < previous.end.getTime()) {
			byWork.set(key, { outcome: normalized, end });
		}
	}
	const selected = [...byWork.values()].map(({ outcome }) => outcome);
	// The recorder's record for the merged commit, unless the outcome already carries its own attribution.
	const attributionOf = (outcome: BoardOutcomeSnapshot) => {
		const recorded = snapshot.attributions?.[String(outcome.tested_commit)];
		return outcome.attribution ?? (recorded ? { ...recorded.roles, human_edits: recorded.human_edits } : undefined);
	};
	const authorship = attributionShares(selected.map((outcome) => ({ roles: attributionOf(outcome) ?? {} })));
	const laneCounts = { quick: 0, careful: 0, deep: 0, express: 0 };
	const leads: number[] = [];
	let autonomous = 0;
	let autonomySample = 0;
	const costs: Array<{
		value: number;
		unit: string;
		source: string;
		status: "known" | "estimated" | "unavailable";
	}> = [];

	for (const outcome of selected) {
		laneCounts[outcome.lane] += 1;
		const end = outcomeEnd(outcome);
		const created = outcome.created_at ? new Date(outcome.created_at) : null;
		const lead =
			outcome.lead_time_hours ??
			(end && created
				? (end.getTime() - created.getTime()) / (60 * 60 * 1000)
				: undefined);
		if (typeof lead === "number" && lead >= 0) leads.push(lead);
		const costValue = outcome.cost?.value ?? outcome.cost?.amount ?? outcome.cost_usd;
		const costUnit = outcome.cost?.unit ?? outcome.cost_unit;
		const costSource = outcome.cost?.source ?? outcome.cost_source;
		const costStatus = outcome.cost?.status ?? "known";
		if (
			typeof costValue === "number" &&
			typeof costUnit === "string" &&
			typeof costSource === "string" &&
			costStatus !== "unavailable"
		) {
			costs.push({
				value: costValue,
				unit: costUnit,
				source: costSource,
				status: costStatus,
			});
		}
		const attribution = attributionOf(outcome);
		let autonomousValue: boolean | null = null;
		if (typeof outcome.autonomy === "boolean") autonomousValue = outcome.autonomy;
		else if (attribution) {
			const roles = [
				attribution.selection,
				attribution.authorship,
				attribution.review,
				attribution.authorization,
				attribution.release,
			];
			if (
				roles.every((role) => role !== null && role !== undefined) &&
				typeof attribution.human_edits === "number"
			) {
				autonomousValue =
					roles.every((role) => role === "agent") &&
					attribution.human_edits === 0;
			}
		}
		if (autonomousValue !== null) {
			autonomySample += 1;
			if (autonomousValue) autonomous += 1;
		}
	}

	const firstCost = costs[0];
	const comparable =
		firstCost !== undefined &&
		costs.every(
			(cost) => cost.unit === firstCost.unit && cost.source === firstCost.source,
		);
	const cost =
		costs.length > 0 && comparable
			? {
					value: oneDecimal(
						costs.reduce((total, row) => total + row.value, 0) / costs.length,
					),
					unit: firstCost?.unit ?? null,
					status: costs.some((row) => row.status === "estimated")
						? ("estimated" as const)
						: ("known" as const),
					source: firstCost?.source ?? null,
					sample_size: costs.length,
				}
			: {
					value: null,
					unit: null,
					status: "unavailable" as const,
					source: null,
					sample_size: 0,
				};
	const weeklyDenominator = windowDays / 7;
	const waits = decisionWaitSamples(snapshot, outcomes, start, asOf.getTime());
	const escapeMetric = inWindowEscapeCount(
		outcomes,
		strictOutcomes.length,
		start,
		asOf.getTime(),
	);

	return {
		window_days: windowDays,
		verified_per_week_by_lane: {
			value: {
				quick: oneDecimal(laneCounts.quick / weeklyDenominator),
				careful: oneDecimal(laneCounts.careful / weeklyDenominator),
				deep: oneDecimal(laneCounts.deep / weeklyDenominator),
				express: oneDecimal(laneCounts.express / weeklyDenominator),
			},
			unit: "changes/week",
			sample_size: selected.length,
			unsigned_count: selected.filter((outcome) => outcome.signed === false).length,
		},
		lead_time_hours: meanMetric(leads, "hours"),
		lane_mix_quick_express_pct: {
			value:
				selected.length === 0
					? null
					: oneDecimal(
							((laneCounts.quick + laneCounts.express) / selected.length) *
								100,
						),
			unit: "percent",
			sample_size: selected.length,
		},
		decision_wait_hours: meanMetric(waits, "hours"),
		cost,
		escapes: {
			value: escapeMetric.count,
			unit: "changes",
			sample_size: escapeMetric.sampleSize,
		},
		...(selected.some(attributionOf) ? { authorship } : {}),
		autonomy_share: {
			value:
				autonomySample === 0
					? null
					: oneDecimal((autonomous / autonomySample) * 100),
			unit: "percent",
			sample_size: autonomySample,
		},
	};
}

function boardSpecs(snapshot: BoardSnapshot): Board["specs"] {
	return (snapshot.specs ?? []).map((spec) => ({
		path: spec.path,
		section: spec.section,
		level: spec.level,
		state: spec.state,
		flags: [...spec.flags],
		...(spec.recorded ? { recorded: spec.recorded } : {}),
		...(spec.open_conflicts ? { open_conflicts: [...spec.open_conflicts] } : {}),
		...(spec.open_questions
			? { open_questions: [...spec.open_questions] }
			: {}),
	}));
}

function changedSince(value: { changed_since?: boolean; changed_since_rev?: boolean }): boolean {
	return value.changed_since === true || value.changed_since_rev === true;
}

function snapshotFindings(snapshot: BoardSnapshot): Finding[] {
	return (snapshot.findings ?? []).filter((value): value is Finding => {
		return (
			record(value) &&
			typeof value.code === "string" &&
			(value.severity === "error" ||
				value.severity === "warning" ||
				value.severity === "advise") &&
			(value.rule === null || typeof value.rule === "string") &&
			(value.file === null || typeof value.file === "string") &&
			(value.line === null ||
				(typeof value.line === "number" && Number.isInteger(value.line))) &&
			typeof value.message === "string" &&
			typeof value.fix === "string"
		);
	});
}

function observations(snapshot: BoardSnapshot): NonNullable<Board["observations"]> {
	return [
		...(snapshot.observations ?? []),
		...(snapshot.forge_observations ?? []),
		...(snapshot.decision_observations ?? []),
	].map((observation) => ({
		...observation,
		...(observation.id ? { id: observation.id } : {}),
		schema_version: 1 as const,
	}));
}

function renderMetadata(snapshot: BoardSnapshot): RenderMetadata {
	return {
		repository: snapshot.repository ?? "repository",
		branch: snapshot.branch ?? null,
		revision: snapshot.rev ?? null,
		level: snapshot.level ?? snapshot.policy?.level ?? "observe",
	};
}

/** The recorder's careful rows, kept on the board so their labels are shown. Other boards are unchanged. */
function carefulRows(snapshot: BoardSnapshot): Pick<Board, "work_outcomes"> {
	const rows = (snapshot.work_outcomes ?? []).filter((row) => row.lane === "careful" && row.signed === false);
	return rows.length ? { work_outcomes: rows as unknown as NonNullable<Board["work_outcomes"]> } : {};
}

export function projectBoard(
	snapshot: BoardSnapshot,
	now: Date | string,
	since?: string,
): Board {
	const asOf = asTime(now);
	const trust = trustStatus(snapshot, asOf);
	const allEvents = [
		...(snapshot.events ?? []),
		...(snapshot.works ?? []).flatMap((work) => work.events ?? []),
	];
	const globalEvents = distinctEvents(allEvents);
	const findings = snapshotFindings(snapshot);
	for (const id of globalEvents.duplicates) {
		findings.push(finding("TN-EV-DUP", { id }));
	}
	if (
		snapshot.records_ref_tip_expected &&
		snapshot.records_ref_tip_actual !== undefined &&
		snapshot.records_ref_tip_expected !== snapshot.records_ref_tip_actual
	) {
		findings.push(
			finding("TN-RECORD-TIP", {
				expected: snapshot.records_ref_tip_expected,
				actual: snapshot.records_ref_tip_actual ?? "null",
			}),
		);
	}
	findings.sort(
		(left, right) =>
			left.code.localeCompare(right.code) || left.message.localeCompare(right.message),
	);

	const works = [...(snapshot.works ?? []), ...(snapshot.merged_works ?? [])];
	const proofWorks = Object.keys(snapshot.alpha0_records ?? {}).flatMap((filename) => {
		const match = /^proof\/(pr-\d+)\/.+\.json$/.exec(filename);
		return match?.[1] && !works.some((work) => work.id === match[1])
			? [{ id: match[1] }]
			: [];
	});
	const allWorks = [...works, ...proofWorks];
	const items: BoardItem[] = [];
	const conflicts: Array<{ work: string; heads: string[] | null }> = [];
	for (const work of allWorks) {
		const reduced = eventState(work, asOf);
		reduced.item.guarantee =
			trust.status === "unavailable"
				? "unavailable"
				: trust.status === "detected" &&
						reduced.item.guarantee?.includes("enforced")
					? "detected"
					: reduced.item.guarantee ?? trust.status;
		items.push(reduced.item);
		for (const heads of reduced.conflicts)
			conflicts.push({ work: work.id, heads });
		for (const boardFinding of reduced.findings) {
			if (
				!findings.some(
					(current) =>
						current.code === boardFinding.code &&
						current.message === boardFinding.message,
				)
			) {
				findings.push(boardFinding);
			}
		}
		for (const id of reduced.duplicates) {
			if (!findings.some((candidate) => candidate.code === "TN-EV-DUP" && candidate.message.includes(id))) {
				findings.push(finding("TN-EV-DUP", { id }));
			}
		}
	}
	for (const raw of snapshot.conflicts ?? []) {
		conflicts.push(
			typeof raw === "string" ? { work: raw, heads: null } : raw,
		);
	}

	const decisionRows = decisionQueue(snapshot.decision_queue);
	const reviewRows = reviewQueue(snapshot.review_queue ?? snapshot.reviews);
	const specs = boardSpecs(snapshot);
	const output: Board & { "x-render"?: RenderMetadata } = {
		schema_version: 1,
		as_of: iso(asOf),
		read: {
			main: snapshot.read?.main ?? null,
			branches: [...(snapshot.read?.branches ?? [])],
			records: snapshot.read?.records ?? null,
		},
		specs: since
			? specs.filter((_, index) => {
					const spec = snapshot.specs?.[index];
					return spec ? changedSince(spec) : false;
				})
			: specs,
		pending_blessings: [...(snapshot.pending_blessings ?? [])].map((item) => ({
			...item,
			conflicts: [...item.conflicts],
			open_questions: [...item.open_questions],
		})),
		spec_debt: [...(snapshot.spec_debt ?? [])],
		items: since
			? items.filter((item) => changedSince(item))
			: items,
		decision_queue: since
			? decisionRows.filter(
					(_, index) => {
						const row = snapshot.decision_queue?.[index];
						return typeof row === "object" && changedSince(row);
					},
				)
			: decisionRows,
		review_queue: since
			? reviewRows.filter((_, index) => {
					const row = (snapshot.review_queue ?? snapshot.reviews)?.[index];
					return typeof row === "object" && changedSince(row);
				})
			: reviewRows,
		active_runs: activeRuns(snapshot.active_runs),
		areas: [...(snapshot.areas ?? [])],
		campaigns: (snapshot.campaigns ?? []).map((campaign) =>
			typeof campaign === "string"
				? campaign
				: {
						...(typeof campaign.id === "string" ? { id: campaign.id } : {}),
						...(typeof campaign.title === "string"
							? { title: campaign.title }
							: {}),
						...(typeof campaign.station === "string"
							? { station: campaign.station }
							: {}),
						...(typeof campaign.read_only === "boolean"
							? { read_only: campaign.read_only }
							: {}),
						...campaignFields(campaign),
					},
		),
		conflicts,
		flow: flow(snapshot, asOf),
		escalations: (snapshot.escalations ?? []).map((escalation) =>
			typeof escalation === "string"
				? escalation
				: {
						work: String(escalation.work ?? ""),
						reason: String(escalation.reason ?? ""),
						...(typeof escalation.path === "string"
							? { path: escalation.path }
							: {}),
					},
		),
		modes: modes(snapshot),
		findings,
		...(since ? { since } : {}),
		friction: friction(snapshot),
		...carefulRows(snapshot),
		trust,
		observations: observations(snapshot),
		"x-render": renderMetadata(snapshot),
	};
	return output;
}

export function normalizeBoard(board: Board): Board {
	return {
		...board,
		spec_debt: board.spec_debt ?? [],
		decision_queue: (board.decision_queue ?? []).map((entry) =>
			typeof entry === "string" ? { request_id: entry } : { ...entry },
		),
		review_queue: (board.review_queue ?? []).map((entry) =>
			typeof entry === "string" ? { work: entry } : { ...entry },
		),
		active_runs: (board.active_runs ?? []).map((entry) =>
			typeof entry === "string" ? { work: entry } : { ...entry },
		),
		conflicts: (board.conflicts ?? []).map((entry) =>
			typeof entry === "string" ? { work: entry, heads: null } : { ...entry },
		),
	};
}

function metadata(board: Board): RenderMetadata {
	const value: unknown = Reflect.get(board, "x-render");
	if (
		record(value) &&
		typeof value.repository === "string" &&
		(value.branch === null || typeof value.branch === "string") &&
		(value.revision === null || typeof value.revision === "string") &&
		typeof value.level === "string"
	) {
		return {
			repository: value.repository,
			branch: value.branch,
			revision: value.revision,
			level: value.level,
		};
	}
	return {
		repository: "repository",
		branch: board.read.branches[0] ?? "main",
		revision: board.read.main,
		level: "observe",
	};
}

function markdownEscape(value: unknown): string {
	return String(value)
		.replaceAll("\\", "\\\\")
		.replaceAll("`", "\\`")
		.replaceAll("*", "\\*")
		.replaceAll("_", "\\_")
		.replaceAll("[", "\\[")
		.replaceAll("]", "\\]");
}

function htmlEscape(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

function renderMarkdown(board: Board): string {
	const value = normalizeBoard(board);
	const details = metadata(value);
	const items = value.items ?? [];
	const decisions = value.decision_queue ?? [];
	const reviews = value.review_queue ?? [];
	const conflicts = value.conflicts ?? [];
	const frictionRows = value.friction ?? [];
	const changed = items.filter((item) => item.changed_since === true);
	const blocked = items.filter(
		(item) =>
			item.status.toLowerCase() === "blocked" ||
			conflicts.some(
				(conflict) => typeof conflict !== "string" && conflict.work === item.id,
			),
	);
	const eligibleDecisions = decisions.filter(
		(entry) => typeof entry === "string" || entry.actor_eligible !== false,
	);
	const humanReviews = reviews.filter(
		(entry) => typeof entry !== "string" && entry.requires_human === true,
	);
	const queuedWorks = new Set(
		[
			...eligibleDecisions.map((entry) =>
				typeof entry === "string"
					? entry
					: entry.work ?? entry.request_id,
			),
			...humanReviews.map((entry) =>
				typeof entry === "string" ? entry : entry.work,
			),
		],
	);
	const pendingBlessings = value.pending_blessings ?? [];
	const ownerWaiting = items.filter(
		(item) =>
			!queuedWorks.has(item.id) &&
			item.next_actions.some(
				(action) => action.who === "owner" || action.who === "human",
			),
	);
	const pendingCount =
		eligibleDecisions.length +
		humanReviews.length +
		ownerWaiting.length +
		pendingBlessings.length;
	const header = `${details.repository} · ${[
		details.branch,
		details.revision?.slice(0, 7),
	]
		.filter(Boolean)
		.join(" ")} · level ${details.level}`;
	const lines = [header];

	if (items.length === 0) lines.push("No active work items.");
	if (pendingCount > 0) {
		lines.push(`Waiting for you (${pendingCount})`);
		for (const entry of eligibleDecisions) {
			if (typeof entry === "string") {
				lines.push(`  Decision ${markdownEscape(entry)}`);
				continue;
			}
			lines.push(
				`  ${markdownEscape(entry.work ?? entry.request_id)} · ${markdownEscape(
					entry.decision_kind ?? "decision",
				)}${entry.target ? ` · ${markdownEscape(entry.target)}` : ""}`,
			);
		}
		for (const entry of humanReviews) {
			if (typeof entry !== "string")
				lines.push(`  Review ${markdownEscape(entry.work)}`);
		}
		for (const item of ownerWaiting) {
			lines.push(`  ${markdownEscape(item.id)} · ${markdownEscape(item.title)}`);
		}
		for (const blessing of pendingBlessings) {
			lines.push(
				`  Bless ${markdownEscape(blessing.path)}#${markdownEscape(
					blessing.section,
				)}`,
			);
		}
	}
	if (blocked.length > 0) {
		lines.push(`Blocked (${blocked.length})`);
		for (const item of blocked) {
			const heads = conflicts.find(
				(conflict) => typeof conflict !== "string" && conflict.work === item.id,
			);
			lines.push(
				`  ${markdownEscape(item.id)} · ${markdownEscape(item.title)}${
					heads && typeof heads !== "string" && heads.heads
						? ` · heads ${heads.heads.join(", ")}`
						: ""
				}`,
			);
		}
	}
	if (changed.length > 0) {
		lines.push(`Changed since you looked (${changed.length})`);
		for (const item of changed)
			lines.push(`  ${markdownEscape(item.id)} · ${markdownEscape(item.title)}`);
	}
	if (frictionRows.length > 0) {
		lines.push(`Friction (${frictionRows.length})`);
		for (const row of frictionRows) {
			lines.push(
				`  ${markdownEscape(row.rule)} · refusals ${row.refusals} · not useful ${row.not_useful_pct}% · false blocks ${row.false_blocks_per_100}/100${row.flagged_for_demotion ? " · flag for demotion" : ""}`,
			);
		}
	}
	const careful = (value.work_outcomes ?? []).filter((row) => row.lane === "careful");
	if (careful.length > 0) {
		lines.push(`Careful outcomes (${careful.length})`);
		for (const row of careful) {
			const labels = [
				"unsigned",
				...(row.self_accepted ? ["self-accepted"] : []),
				...(row.shared_roles ?? []).map((entry) => `shared roles: ${entry.actor} (${entry.roles.join(", ")})`),
				...(row.baseline_source === "recorded-local" ? ["baseline recorded locally. CI did not rerun it"] : []),
			];
			lines.push(`  ${markdownEscape(row.work)} · ${markdownEscape(row.packet ?? "")} · ${row.endpoint} · ${markdownEscape(labels.join(" · "))}`);
		}
	}
	const boardFlow = value.flow;
	if (boardFlow) {
		lines.push("Flow");
		if (boardFlow.verified_per_week_by_lane) {
			const lanes = boardFlow.verified_per_week_by_lane;
			lines.push(
				`  Verified per week by lane · quick ${lanes.value.quick} · careful ${lanes.value.careful} · deep ${lanes.value.deep} · express ${lanes.value.express} · n=${lanes.sample_size}${lanes.unsigned_count === undefined ? "" : ` · unsigned ${lanes.unsigned_count}`}`,
			);
		}
		if (boardFlow.lead_time_hours) {
			lines.push(
				`  Lead time · median ${boardFlow.lead_time_hours.median.value ?? "unavailable"} hours · p85 ${boardFlow.lead_time_hours.p85.value ?? "unavailable"} hours · n=${boardFlow.lead_time_hours.median.sample_size}`,
			);
		}
		if (boardFlow.lane_mix_quick_express_pct) {
			lines.push(
				`  Quick + express · ${boardFlow.lane_mix_quick_express_pct.value ?? "unavailable"}% · n=${boardFlow.lane_mix_quick_express_pct.sample_size}`,
			);
		}
		if (boardFlow.cost) {
			lines.push(
				`  Cost · ${boardFlow.cost.value ?? "unavailable"}${boardFlow.cost.unit ? ` ${boardFlow.cost.unit}` : ""} · ${boardFlow.cost.status} · n=${boardFlow.cost.sample_size}`,
			);
		}
		if (boardFlow.decision_wait_hours) {
			lines.push(
				`  Decision wait · median ${boardFlow.decision_wait_hours.median.value ?? "unavailable"} hours · p85 ${boardFlow.decision_wait_hours.p85.value ?? "unavailable"} hours · n=${boardFlow.decision_wait_hours.median.sample_size}`,
			);
		}
		if (boardFlow.escapes) {
			lines.push(
				`  Escapes · ${boardFlow.escapes.value ?? "unavailable"} · n=${boardFlow.escapes.sample_size}`,
			);
		}
		if (boardFlow.authorship) {
			const { agent, person, unknown, total } = boardFlow.authorship;
			lines.push(`  Authored by · agent ${agent} · owner account ${person} · unknown ${unknown} · n=${total}`);
			lines.push("  Tenet cannot tell an owner from an agent using that account.");
		}
		if (boardFlow.autonomy_share) {
			lines.push(
				`  Autonomous share · ${boardFlow.autonomy_share.value ?? "unavailable"}% · n=${boardFlow.autonomy_share.sample_size}`,
			);
		}
	}

	if (value.specs.length > 0) {
		lines.push("Specifications");
		const pending = new Map(
			value.pending_blessings.map((entry) => [
				`${entry.path}\0${entry.section}`,
				entry,
			]),
		);
		let path = "";
		for (const spec of value.specs) {
			if (spec.path !== path) {
				path = spec.path;
				lines.push(markdownEscape(path));
			}
			lines.push(
				`  ${markdownEscape(spec.section)} · ${markdownEscape(spec.state)}`,
			);
			const pendingItem = pending.get(`${spec.path}\0${spec.section}`);
			const conflictIds = [
				...(spec.open_conflicts ?? []),
				...(pendingItem?.conflicts ?? []),
			];
			const questionIds = [
				...(spec.open_questions ?? []),
				...(pendingItem?.open_questions ?? []),
			];
			if (conflictIds.length)
				lines.push(`    Open conflicts: ${conflictIds.map(markdownEscape).join(", ")}`);
			if (questionIds.length)
				lines.push(`    Open questions: ${questionIds.map(markdownEscape).join(", ")}`);
		}
	}
	if (items.length > 0) {
		lines.push("Active work");
		for (const item of items) {
			lines.push(
				`  ${markdownEscape(item.id)} · ${markdownEscape(item.title)} · ${markdownEscape(item.station)} · ${markdownEscape(item.status)}`,
			);
			for (const action of item.next_actions) {
				lines.push(
					`    ${markdownEscape(action.who)} · ${markdownEscape(action.action)} · ${markdownEscape(action.reason)} · ${markdownEscape(action.command)}`,
				);
			}
		}
	}
	if (value.trust) lines.push(`Trust · ${value.trust.status}`);
	if ((value.active_runs ?? []).length > 0) {
		lines.push("Active runs");
		for (const run of value.active_runs ?? []) {
			lines.push(
				typeof run === "string"
					? `  ${markdownEscape(run)}`
					: `  ${markdownEscape(run.work)} · ${markdownEscape(
							run.station ?? run.step ?? "active",
						)}`,
			);
		}
	}
	if ((value.areas ?? []).length > 0) {
		lines.push("Areas");
		for (const area of value.areas ?? [])
			lines.push(
				`  ${markdownEscape(area.name)} · owner ${markdownEscape(area.owner)} · ${markdownEscape(
					area.readiness ?? area.health ?? "unknown",
				)}`,
			);
	}
	if ((value.campaigns ?? []).length > 0) {
		lines.push("Campaigns");
		for (const campaign of value.campaigns ?? []) {
			lines.push(
				typeof campaign === "string"
					? `  ${markdownEscape(campaign)}`
					: `  ${markdownEscape(campaign.id ?? campaign.title ?? "campaign")}${markdownEscape(campaignLine(campaign))}`,
			);
		}
	}
	if ((value.escalations ?? []).length > 0) {
		lines.push("Escalations");
		for (const escalation of value.escalations ?? []) {
			lines.push(
				typeof escalation === "string"
					? `  ${markdownEscape(escalation)}`
					: `  ${markdownEscape(escalation.work)} · ${markdownEscape(escalation.reason)}`,
			);
		}
	}
	if ((value.observations ?? []).length > 0) {
		lines.push(`Observations (${value.observations?.length ?? 0})`);
		for (const observation of value.observations ?? []) {
			const reason =
				record(observation.data) && typeof observation.data.reason === "string"
					? ` · ${observation.data.reason}`
					: "";
			const id =
				typeof observation.id === "string" ? ` · ${observation.id}` : "";
			lines.push(
				`  ${markdownEscape(observation.kind)}${markdownEscape(reason)}${markdownEscape(id)}`,
			);
		}
	}
	if ((value.findings ?? []).length > 0) {
		lines.push(`Findings (${value.findings?.length ?? 0})`);
		for (const boardFinding of value.findings ?? [])
			lines.push(
				`  ${markdownEscape(boardFinding.code)} · ${markdownEscape(
					boardFinding.message,
				)}`,
			);
	}
	return `${lines.join("\n")}\n`;
}

export function renderBoard(board: Board): { markdown: string; html: string } {
	const markdown = renderMarkdown(board);
	const html = [
		"<!doctype html>",
		'<html lang="en">',
		"<head>",
		'<meta charset="utf-8">',
		'<meta name="viewport" content="width=device-width,initial-scale=1">',
		"<title>Tenet board</title>",
		"<style>body{font-family:system-ui,sans-serif;max-width:76rem;margin:2rem auto;padding:0 1rem;color:#24292f;background:#fff}pre{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.55}</style>",
		"</head>",
		`<body><pre>${htmlEscape(markdown)}</pre></body>`,
		"</html>",
		"",
	].join("\n");
	return { markdown, html };
}
