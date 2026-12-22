import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

const lanes = ["quick", "careful", "deep", "express"];
const hour = 3_600_000;
const day = 24 * hour;

function main() {
	const options = parseArgs(process.argv.slice(2));
	if (options.help) {
		process.stdout.write(
			"Usage: node scripts/pilot-metrics.mjs [--cwd <project>] [--records-ref <ref>] [--as-of <ISO-8601>]\n",
		);
		return;
	}

	const cwd = path.resolve(options.cwd);
	const ref = options.recordsRef;
	let tip;
	try {
		tip = git(cwd, ["rev-parse", "--verify", `${ref}^{commit}`]).trim();
	} catch (error) {
		throw new Error(`records ref ${ref} is unavailable: ${error.message}`);
	}
	let contents;
	try {
		contents = git(cwd, ["show", `${tip}:board/board.json`]);
	} catch (error) {
		throw new Error(
			`records board/board.json is unavailable: ${error.message}`,
		);
	}
	const source = JSON.parse(contents);
	if (!record(source) || source.schema_version !== 1) {
		throw new Error("board/board.json must be a schema_version 1 object");
	}
	const asOfRaw =
		options.asOf ?? git(cwd, ["show", "-s", "--format=%cI", tip]).trim();
	const asOf = validTime(asOfRaw);
	if (asOf === null) throw new Error(`invalid --as-of timestamp: ${asOfRaw}`);

	process.stdout.write(
		`${JSON.stringify(measure(source, asOfRaw, asOf, ref, tip), null, 2)}\n`,
	);
}

function parseArgs(argv) {
	const options = {
		cwd: process.cwd(),
		recordsRef: "refs/tenet/records",
		asOf: undefined,
		help: false,
	};
	for (let index = 0; index < argv.length; index += 1) {
		const value = argv[index];
		if (value === "--help" || value === "-h") {
			options.help = true;
			continue;
		}
		if (value === "--cwd") {
			options.cwd = optionValue(argv, ++index, "--cwd");
			continue;
		}
		if (value === "--records-ref") {
			options.recordsRef = optionValue(argv, ++index, "--records-ref");
			continue;
		}
		if (value === "--as-of") {
			options.asOf = optionValue(argv, ++index, "--as-of");
			continue;
		}
		throw new Error(`unknown option: ${value}`);
	}
	return options;
}

function optionValue(argv, index, name) {
	const value = argv[index];
	if (value === undefined || value.startsWith("--")) {
		throw new Error(`${name} requires a value`);
	}
	return value;
}

function measure(snapshot, asOfRaw, asOf, recordsRef, recordsTip) {
	const windowDays = positiveNumber(snapshot.flow_window_days) ?? 30;
	const start = asOf - windowDays * day;
	const outcomes = selectedOutcomes(snapshot, start, asOf);
	const leadSamples = Object.fromEntries(lanes.map((lane) => [lane, []]));
	const laneCounts = Object.fromEntries(lanes.map((lane) => [lane, 0]));
	let autonomous = 0;
	let autonomySample = 0;

	for (const outcome of outcomes) {
		// Legacy rows predate signing. Keep the existing metric for those records.
		if (outcome.signed === true || (outcome.signed === undefined && outcome.claims === undefined && !/^pr-[1-9]\d*$/.test(String(outcome.work ?? "")))) {
			laneCounts[outcome.lane] += 1;
		}
		const lead = leadTime(outcome);
		if (lead !== null) leadSamples[outcome.lane].push(lead);
		const autonomy = autonomousOutcome(outcome);
		if (autonomy !== null) {
			autonomySample += 1;
			if (autonomy) autonomous += 1;
		}
	}

	const decisions = acceptedHumanDecisions(snapshot);
	const selectedWorks = new Set(
		outcomes.map((outcome) => outcome.work).filter(isText),
	);
	const linkedDecisions = decisions.rows.filter(
		(decision) => decision.work && selectedWorks.has(decision.work),
	);
	const waits = decisionWaitSamples(snapshot, start, asOf);
	const leadTimeSamples = Object.values(leadSamples).flat();
	const verifiedCount = Object.values(laneCounts).reduce((total, count) => total + count, 0);
	const humanDecisionCount = decisions.available
		? linkedDecisions.length
		: null;

	return {
		schema_version: 1,
		records: { ref: recordsRef, tip: recordsTip },
		as_of: asOfRaw,
		window_days: windowDays,
		v_h1: {
			verified_changes: {
				value: verifiedCount,
				unit: "changes",
				sample_size: verifiedCount,
				by_lane: laneCounts,
			},
		},
		v_m3: {
			lead_time_hours: {
				overall: distribution(leadTimeSamples, "hours"),
				by_lane: Object.fromEntries(
					lanes.map((lane) => [lane, distribution(leadSamples[lane], "hours")]),
				),
			},
		},
		v_m6: {
			human_decisions: {
				value: humanDecisionCount,
				unit: "decisions",
				sample_size: outcomes.length,
				per_verified_change: {
					value:
						humanDecisionCount === null || outcomes.length === 0
							? null
							: oneDecimal(humanDecisionCount / outcomes.length),
					unit: "decisions/change",
					sample_size: outcomes.length,
				},
			},
			decision_wait_hours: distribution(waits, "hours"),
		},
		v_m9: {
			autonomy_share: {
				value:
					autonomySample === 0
						? null
						: oneDecimal((autonomous / autonomySample) * 100),
				unit: "percent",
				sample_size: autonomySample,
			},
		},
	};
}

export function selectedOutcomes(snapshot, start, asOf) {
	const strict = array(snapshot.work_outcomes);
	const legacy = array(snapshot.verified_outcomes);
	const candidates = [
		...strict.map((outcome) => normalizeOutcome(outcome, false)),
		...legacy.map((outcome) => normalizeOutcome(outcome, true)),
	];
	const byWork = new Map();
	for (const [index, outcome] of candidates.entries()) {
		if (
			!outcome ||
			!lanes.includes(outcome.lane) ||
			!["checked", "integrated"].includes(outcome.endpoint) || !outcomeClaimsSatisfied(outcome)
		) {
			continue;
		}
		const verified = validTime(outcome.verified_at);
		if (verified === null || verified < start || verified >= asOf) continue;
		const key = isText(outcome.work) ? outcome.work : `@outcome-${index}`;
		const previous = byWork.get(key);
		if (!previous || verified < previous.verified) {
			byWork.set(key, { outcome, verified });
		}
	}
	return [...byWork.values()].map(({ outcome }) => outcome);
}

function outcomeClaimsSatisfied(outcome) {
	if (record(outcome.claims)) return outcome.claims.all_satisfied === true;
	if (outcome.claims !== undefined || outcome.signed !== undefined || outcome.tested_commit !== undefined) return false;
	if (outcome.all_claims_satisfied === false || outcome.claims_satisfied === false) return false;
	if (outcome.all_claims_satisfied === true || outcome.claims_satisfied === true) return true;
	return outcome.lane !== "quick" || !/^pr-[1-9]\d*$/.test(String(outcome.work ?? ""));
}

function normalizeOutcome(value, legacy) {
	if (!record(value)) return null;
	const verifiedAt = text(value.verified_at) ?? text(value.decided_at);
	if (!legacy) return { ...value, verified_at: verifiedAt };
	return {
		...value,
		endpoint: text(value.endpoint) ?? "checked",
		verified_at: verifiedAt,
	};
}

function leadTime(outcome) {
	if (number(outcome.lead_time_hours) && outcome.lead_time_hours >= 0) {
		return outcome.lead_time_hours;
	}
	const created = validTime(outcome.created_at);
	const verified = validTime(outcome.verified_at);
	if (created === null || verified === null || verified < created) return null;
	return (verified - created) / hour;
}

function autonomousOutcome(outcome) {
	if (typeof outcome.autonomy === "boolean") return outcome.autonomy;
	if (!record(outcome.attribution)) return null;
	const roles = [
		outcome.attribution.selection,
		outcome.attribution.authorship,
		outcome.attribution.review,
		outcome.attribution.authorization,
		outcome.attribution.release,
	];
	if (
		roles.some((role) => role === null || role === undefined) ||
		typeof outcome.attribution.human_edits !== "number"
	) {
		return null;
	}
	return (
		roles.every((role) => role === "agent") &&
		outcome.attribution.human_edits === 0
	);
}

function acceptedHumanDecisions(snapshot) {
	const regular = Array.isArray(snapshot.decisions) ? snapshot.decisions : null;
	const legacy = Array.isArray(snapshot.cp0049_decisions)
		? snapshot.cp0049_decisions
		: null;
	if (regular === null && legacy === null) {
		return { available: false, rows: [] };
	}
	const rows = [
		...(regular ?? []).map((value) => ({ legacy: false, value })),
		...(legacy ?? []).map((value) => ({ legacy: true, value })),
	];
	const deduplicated = new Map();
	for (const [index, row] of rows.entries()) {
		const decision = acceptedHumanDecision(row.value, row.legacy, index);
		if (decision && !deduplicated.has(decision.key)) {
			deduplicated.set(decision.key, { work: decision.work });
		}
	}
	return { available: true, rows: [...deduplicated.values()] };
}

function acceptedHumanDecision(value, legacy, index) {
	if (!record(value) || !humanActor(value)) return null;
	const accepted =
		legacy || value.accepted === true || value.status === "accepted";
	if (!accepted) return null;
	return {
		key: text(value.request_id) ?? text(value.id) ?? `@${index}`,
		work: decisionWork(value),
	};
}

function humanActor(decision) {
	if (
		decision.actor_kind === "agent" ||
		decision.actor_type === "agent" ||
		decision.actor_kind === "policy" ||
		decision.actor_type === "policy"
	) {
		return false;
	}
	const actor = text(decision.actor) ?? text(decision.answered_by);
	return actor !== "agent" && actor !== "policy" && actor !== null;
}

function decisionWork(decision) {
	const direct = text(decision.work);
	if (direct) return direct;
	const target = text(decision.target);
	if (!target) return null;
	return target.split("/", 1)[0] || null;
}

function decisionWaitSamples(snapshot, start, asOf) {
	const requests = decisionWaitRequests(snapshot);
	return [
		...requestDecisionWaits(requests, start, asOf),
		...outcomeDecisionWaits(snapshot, start, asOf),
	];
}

function decisionWaitRequests(snapshot) {
	const requests = new Map();
	for (const decision of [
		...array(snapshot.decisions),
		...array(snapshot.cp0049_decisions),
	]) {
		if (!record(decision)) continue;
		addDecisionWaitTimes(requests, decision);
	}
	return requests;
}

function addDecisionWaitTimes(requests, decision) {
	const request = text(decision.request_id) ?? text(decision.id);
	if (!request) return;
	const row = requests.get(request) ?? { presented: [], accepted: [] };
	const presented =
		text(decision.presented_at) ?? text(decision.presentation_at);
	const presentedAt = validTime(presented);
	if (presentedAt !== null) row.presented.push(presentedAt);
	if (decision.accepted === true || decision.status === "accepted") {
		const accepted = validTime(
			text(decision.accepted_answer_at) ??
				text(decision.answered_at) ??
				text(decision.accepted_at) ??
				text(decision.recorded_at),
		);
		if (accepted !== null) row.accepted.push(accepted);
	}
	requests.set(request, row);
}

function requestDecisionWaits(requests, start, asOf) {
	const waits = [];
	for (const row of requests.values()) {
		row.presented.sort((left, right) => left - right);
		row.accepted.sort((left, right) => left - right);
		for (const accepted of row.accepted) {
			if (accepted < start || accepted >= asOf) continue;
			const presented = row.presented.find((value) => value <= accepted);
			if (presented !== undefined) {
				waits.push((accepted - presented) / hour);
				break;
			}
		}
	}
	return waits;
}

function outcomeDecisionWaits(snapshot, start, asOf) {
	const waits = [];
	for (const outcome of [
		...array(snapshot.work_outcomes),
		...array(snapshot.verified_outcomes),
	]) {
		if (!record(outcome) || !number(outcome.decision_wait_hours)) continue;
		if (outcome.decision_wait_hours < 0) continue;
		const accepted = validTime(
			text(outcome.accepted_answer_at) ?? text(outcome.decided_at),
		);
		if (accepted !== null && accepted >= start && accepted < asOf) {
			waits.push(outcome.decision_wait_hours);
		}
	}
	return waits;
}

function distribution(samples, unit) {
	const sorted = [...samples].sort((left, right) => left - right);
	return {
		median: {
			value: nearestRank(sorted, 0.5),
			unit,
			sample_size: samples.length,
		},
		p85: {
			value: nearestRank(sorted, 0.85),
			unit,
			sample_size: samples.length,
		},
	};
}

function nearestRank(sorted, percentile) {
	if (sorted.length === 0) return null;
	const value = sorted[Math.ceil(percentile * sorted.length) - 1];
	return value === undefined ? null : oneDecimal(value);
}

export function git(cwd, args) {
	const result = spawnSync("git", ["-C", cwd, ...args], {
		encoding: "utf8",
		env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
		shell: false,
		windowsHide: true,
	});
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(result.stderr.trim() || `git ${args.join(" ")} failed`);
	}
	return result.stdout;
}

export function validTime(value) {
	if (!isText(value)) return null;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? parsed : null;
}

function positiveNumber(value) {
	return typeof value === "number" && Number.isFinite(value) && value > 0
		? value
		: null;
}

function number(value) {
	return typeof value === "number" && Number.isFinite(value);
}

function oneDecimal(value) {
	return Number(value.toFixed(1));
}

function isText(value) {
	return typeof value === "string" && value.length > 0;
}

const text = (value) => (isText(value) ? value : null);
const record = (value) =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const array = (value) => (Array.isArray(value) ? value : []);

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
	try {
		main();
	} catch (error) {
		process.stderr.write(`pilot-metrics: ${error.message}\n`);
		process.exitCode = 1;
	}
}
