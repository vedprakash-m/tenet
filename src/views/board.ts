import type { Finding } from "../core/output.js";
import type { Board } from "../types/generated.js";
import type {
	BoardEventSnapshot,
	BoardOutcomeSnapshot,
	BoardSnapshot,
	BoardWorkSnapshot,
} from "./board-snapshot.js";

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
	code: "TN-EV-DUP" | "TN-RECORD-TIP",
	values: Record<string, string>,
): Finding {
	if (code === "TN-EV-DUP") {
		return {
			code,
			severity: "error",
			rule: null,
			file: null,
			line: null,
			message: `Duplicate event ID ${values.id} has conflicting content.`,
			fix: `Keep one canonical event for ${values.id} and remove the conflicting entry.`,
		};
	}
	return {
		code,
		severity: "warning",
		rule: null,
		file: null,
		line: null,
		message: `Records ref tip drifted from ${values.expected} to ${values.actual} during board read.`,
		fix: "Re-run `tenet board --fetch` to read a consistent snapshot.",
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

function eventState(
	work: BoardWorkSnapshot,
	now: Date,
): { item: BoardItem; conflictHeads: string[] | null; duplicates: string[] } {
	const distinct = distinctEvents(work.events ?? []);
	const creation = distinct.events.filter(({ type }) => type === "work.created");
	const canonicalCreation = creation.length === 1 ? creation[0] : undefined;
	const base = canonicalCreation ? eventData(canonicalCreation) : {};
	let title =
		typeof work.title === "string"
			? work.title
			: typeof base.title === "string"
				? base.title
				: work.id;
	let station =
		typeof work.station === "string"
			? work.station
			: typeof base.station === "string"
				? base.station
				: "intake";
	let justifiedStation =
		typeof base.station === "string" ? base.station : null;
	let tentative = false;
	let conflictHeads: string[] | null = null;
	const applied = new Set(creation.map(({ id }) => id));

	if (creation.length === 1) {
		let remaining = distinct.events.filter(
			({ id, type }) => !applied.has(id) && type !== "work.created",
		);
		for (;;) {
			const eligible = remaining.filter((event) =>
				(event.prev ?? []).every((previous) => applied.has(previous)),
			);
			if (eligible.length === 0) break;
			const byParents = new Map<string, BoardEventSnapshot[]>();
			for (const event of eligible) {
				const key = JSON.stringify([...(event.prev ?? [])].sort());
				byParents.set(key, [...(byParents.get(key) ?? []), event]);
			}
			const concurrent = [...byParents.values()].find((group) => group.length > 1);
			if (concurrent) {
				const states = new Set(
					concurrent
						.map((event) => canonical({ type: event.type, data: eventData(event) })),
				);
				if (states.size > 1) {
					conflictHeads = concurrent.map(({ id }) => id).sort();
					break;
				}
			}
			const current = eligible[0];
			if (!current) break;
			const data = eventData(current);
			if (current.type === "work.moved" && typeof data.station === "string") {
				station = data.station;
				const started = Date.parse(current.time ?? current.at ?? "");
				const pendingHours =
					typeof data.pending_hours === "number"
						? data.pending_hours
						: 24;
				const liveTentative =
					data.tentative === true &&
					Number.isFinite(started) &&
					now.getTime() < started + pendingHours * 60 * 60 * 1000;
				tentative = liveTentative;
				if (!liveTentative && data.tentative !== true) justifiedStation = station;
			} else if (current.type === "work.changed") {
				if (typeof data.station === "string") station = data.station;
				if (typeof data.title === "string") title = data.title;
			}
			applied.add(current.id);
			remaining = remaining.filter(({ id }) => id !== current.id);
		}
	}

	const item: BoardItem = {
		id: work.id,
		title,
		lane: lane(work.lane ?? base.lane),
		station,
		status: work.status ?? "active",
		branch: work.branch ?? null,
		age: work.age ?? null,
		depends_on: work.depends_on ?? [],
		replay:
			typeof work.replay === "string" || work.replay === null
				? work.replay
				: null,
		lease: work.lease ?? null,
		next_actions: work.next_actions ?? [],
		claims: directClaims(work),
		guarantee: work.guarantee ?? work.guarantee_basis ?? null,
		cost: normalizedCost(work.cost ?? work.run_cost),
		justified_station:
			work.justified_station !== undefined
				? work.justified_station
				: justifiedStation,
		tentative: work.tentative ?? tentative,
		self_accepted: work.self_accepted ?? false,
		...(work.changed_since !== undefined || work.changed_since_rev !== undefined
			? { changed_since: work.changed_since ?? work.changed_since_rev ?? false }
			: {}),
	};
	return { item, conflictHeads, duplicates: distinct.duplicates };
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

function outcomeEnd(outcome: BoardOutcomeSnapshot): Date | null {
	const raw = outcome.verified_at ?? outcome.decided_at;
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

function flow(snapshot: BoardSnapshot, asOf: Date): BoardFlow {
	const windowDays = snapshot.flow_window_days ?? 30;
	const start = asOf.getTime() - windowDays * day;
	const byWork = new Map<string, BoardOutcomeSnapshot>();
	const outcomes = [
		...(snapshot.work_outcomes ?? []),
		...(snapshot.verified_outcomes ?? []),
	];
	for (const [index, outcome] of outcomes.entries()) {
		const end = outcomeEnd(outcome);
		if (!end || end.getTime() < start || end.getTime() >= asOf.getTime()) continue;
		if (
			outcome.endpoint &&
			outcome.endpoint !== "checked" &&
			outcome.endpoint !== "integrated" &&
			!outcome.decided_at
		)
			continue;
		const key = outcome.work ?? `@outcome-${index}`;
		const previous = byWork.get(key);
		const previousEnd = previous ? outcomeEnd(previous) : null;
		if (!previousEnd || end.getTime() < previousEnd.getTime()) {
			byWork.set(key, outcome);
		}
	}
	const selected = [...byWork.values()];
	const laneCounts = { quick: 0, careful: 0, deep: 0, express: 0 };
	const leads: number[] = [];
	const waits: number[] = [];
	let autonomous = 0;
	let autonomySample = 0;
	let escaped = 0;
	let escapeSample = 0;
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
		if (
			typeof outcome.decision_wait_hours === "number" &&
			outcome.decision_wait_hours >= 0
		) {
			waits.push(outcome.decision_wait_hours);
		}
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
		const inWindowEscapes = (outcome.escapes ?? [])
			.map((escapeRecord) => ({
				...escapeRecord,
				time: Date.parse(escapeRecord.at),
			}))
			.filter(
				(escapeRecord) =>
					Number.isFinite(escapeRecord.time) &&
					escapeRecord.time >= start &&
					escapeRecord.time < asOf.getTime(),
			)
			.sort((left, right) => left.time - right.time);
		if (inWindowEscapes.length > 0) {
			escapeSample += 1;
			if (inWindowEscapes.at(-1)?.confirmed) escaped += 1;
		} else if (typeof outcome.escaped === "boolean") {
			escapeSample += 1;
			if (outcome.escaped) escaped += 1;
		}
		const attribution = outcome.attribution;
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
			value: escaped,
			unit: "changes",
			sample_size: escapeSample,
		},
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
		if (reduced.conflictHeads)
			conflicts.push({ work: work.id, heads: reduced.conflictHeads });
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
			? specs.filter((_, index) => snapshot.specs?.[index]?.changed_since_rev === true)
			: specs,
		pending_blessings: [...(snapshot.pending_blessings ?? [])].map((item) => ({
			...item,
			conflicts: [...item.conflicts],
			open_questions: [...item.open_questions],
		})),
		spec_debt: [...(snapshot.spec_debt ?? [])],
		items: since
			? items.filter((item) => item.changed_since === true)
			: items,
		decision_queue: since
			? decisionRows.filter(
					(_, index) =>
						typeof snapshot.decision_queue?.[index] !== "string" &&
						(snapshot.decision_queue?.[index] as Exclude<
							NonNullable<BoardSnapshot["decision_queue"]>[number],
							string
						>)?.changed_since_rev === true,
				)
			: decisionRows,
		review_queue: since
			? reviewRows.filter(
					(_, index) =>
						typeof (snapshot.review_queue ?? snapshot.reviews)?.[index] !==
							"string" &&
						((snapshot.review_queue ?? snapshot.reviews)?.[index] as Exclude<
							NonNullable<BoardSnapshot["review_queue"]>[number],
							string
						>)?.changed_since_rev === true,
				)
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
	const pendingCount =
		decisions.filter(
			(entry) => typeof entry === "string" || entry.actor_eligible !== false,
		).length +
		reviews.filter(
			(entry) => typeof entry !== "string" && entry.requires_human === true,
		).length;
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
		for (const entry of decisions) {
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
		for (const entry of reviews) {
			if (typeof entry !== "string" && entry.requires_human === true) {
				lines.push(`  Review ${markdownEscape(entry.work)}`);
			}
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
	const boardFlow = value.flow;
	if (boardFlow) {
		lines.push("Flow");
		if (boardFlow.verified_per_week_by_lane) {
			const lanes = boardFlow.verified_per_week_by_lane;
			lines.push(
				`  Verified per week by lane · quick ${lanes.value.quick} · careful ${lanes.value.careful} · deep ${lanes.value.deep} · express ${lanes.value.express} · n=${lanes.sample_size}`,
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
					: `  ${markdownEscape(campaign.id ?? campaign.title ?? "campaign")}`,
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
