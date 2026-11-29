import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { run } from "../../dist/cli.js";
import type { Board } from "../../dist/types/generated.js";
import { publishBoard } from "../../dist/commands/board.js";
import {
	normalizeBoard,
	projectBoard,
	renderBoard,
} from "../../dist/views/board.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

function deepProject(actual: unknown, expected: unknown): void {
	if (Array.isArray(expected)) {
		assert.ok(Array.isArray(actual));
		assert.equal(actual.length, expected.length);
		expected.forEach((value, index) => {
			deepProject(actual[index], value);
		});
		return;
	}
	if (expected && typeof expected === "object") {
		assert.ok(actual && typeof actual === "object" && !Array.isArray(actual));
		for (const [key, value] of Object.entries(expected)) {
			assert.ok(Object.hasOwn(actual, key), `missing field ${key}`);
			deepProject((actual as Record<string, unknown>)[key], value);
		}
		return;
	}
	assert.deepEqual(actual, expected);
}

test("full board reduces tentative moves and exposes conflict heads", () => {
	const now = "2026-11-23T16:00:00Z";
	const tentative = projectBoard(
		{
			works: [
				{
					id: "pr-5",
					events: [
						{
							id: "01",
							type: "work.created",
							work: "pr-5",
							time: "2026-11-23T12:00:00Z",
							data: { title: "Retry", station: "build", lane: "careful" },
						},
						{
							id: "02",
							prev: ["01"],
							type: "work.moved",
							work: "pr-5",
							time: "2026-11-23T15:30:00Z",
							data: { station: "verify", tentative: true },
						},
					],
				},
			],
		},
		now,
	);
	assert.equal(tentative.items?.[0]?.station, "verify");
	assert.equal(tentative.items?.[0]?.justified_station, "build");
	assert.equal(tentative.items?.[0]?.tentative, true);

	const conflict = projectBoard(
		{
			works: [
				{
					id: "pr-11",
					events: [
						{
							id: "01",
							type: "work.created",
							work: "pr-11",
							time: "2026-11-23T12:00:00Z",
							data: { station: "define", lane: "careful" },
						},
						{
							id: "02",
							prev: ["01"],
							type: "work.moved",
							work: "pr-11",
							time: "2026-11-23T12:05:00Z",
							data: { station: "build" },
						},
						{
							id: "03",
							prev: ["01"],
							type: "work.moved",
							work: "pr-11",
							time: "2026-11-23T12:05:00Z",
							data: { station: "verify" },
						},
					],
				},
			],
		},
		now,
	);
	assert.equal(conflict.items?.[0]?.station, "define");
	assert.deepEqual(conflict.conflicts, [{ work: "pr-11", heads: ["02", "03"] }]);
});

test("full board reads legacy records and surfaces rule friction", () => {
	const result = projectBoard(
		{
			alpha0_records: {
				"proof/pr-3/0123456789abcdef/100-1.json": {
					schema_version: 1,
				},
				"proof/pr-3/latest": {
					id: "100",
					attempt: 1,
				},
				"rules/2026-11.jsonl": [
					{
						rule: "acceptance-passed",
						mode: "advise",
						would_block: false,
						pr: 3,
					},
				],
			},
		},
		"2026-11-23T16:00:00Z",
	);
	deepProject(result.items, [
		{
			id: "pr-3",
			cost: { amount: null, status: "unavailable" },
		},
	]);
	deepProject(result.friction, [
		{
			rule: "acceptance-passed",
			refusals: 0,
		},
	]);
});

test("full board applies since to items, queues and specifications in order", () => {
	const result = projectBoard(
		{
			works: [
				{ id: "pr-6", title: "Unchanged", changed_since_rev: false },
				{ id: "pr-8", title: "Changed", changed_since_rev: true },
			],
			decision_queue: [
				{
					request_id: "req-1",
					work: "pr-6",
					changed_since_rev: false,
				},
				{
					request_id: "req-2",
					work: "pr-8",
					changed_since_rev: true,
				},
			],
			review_queue: [
				{ work: "pr-6", status: "complete", changed_since_rev: false },
				{ work: "pr-8", status: "incomplete", changed_since_rev: true },
			],
			specs: [
				{
					path: "tenet/intent.md",
					section: "vision",
					level: "L0",
					state: "blessed",
					flags: [],
					recorded: "self",
					changed_since_rev: false,
				},
				{
					path: "tenet/intent.md",
					section: "retry",
					level: "L1",
					state: "draft",
					flags: [],
					changed_since_rev: true,
				},
			],
		},
		"2026-11-23T16:00:00Z",
		"commit-before-pr8",
	);
	assert.equal(result.since, "commit-before-pr8");
	assert.deepEqual(result.items?.map(({ id }) => id), ["pr-8"]);
	assert.deepEqual(result.decision_queue, [{ request_id: "req-2", work: "pr-8" }]);
	assert.deepEqual(result.review_queue, [
		{ work: "pr-8", status: "incomplete" },
	]);
	assert.deepEqual(result.specs.map(({ section }) => section), ["retry"]);
});

test("full board reports tamper, records drift, stale trust and observations", () => {
	const result = projectBoard(
		{
			records_ref_tip_expected: "deadbeef",
			records_ref_tip_actual: "cafebabe",
			events: [
				{
					id: "duplicate",
					type: "work.created",
					work: "pr-16",
					by: "ved",
					data: { title: "Tampered A" },
				},
				{
					id: "duplicate",
					type: "work.created",
					work: "pr-16",
					by: "mallory",
					data: { title: "Tampered B" },
				},
			],
			trust_observation: {
				observed_at: "2026-11-15T15:00:00Z",
				merge_requires_status: true,
				branch_protection_enforced: true,
			},
			works: [{ id: "pr-16", guarantee_basis: "enforced*" }],
			observations: [
				{
					kind: "forge-observation",
					schema_version: 1,
					data: { reason: "no-work-stream" },
				},
				{
					kind: "decision-observation",
					schema_version: 1,
					data: { reason: "stale" },
				},
			],
		},
		"2026-11-23T16:00:00Z",
	);
	assert.deepEqual(
		result.findings?.map(({ code }) => code),
		["TN-EV-DUP", "TN-RECORD-TIP"],
	);
	assert.equal(result.items?.[0]?.guarantee, "detected");
	assert.equal(result.observations?.length, 2);
	assert.match(
		renderBoard(result).markdown,
		/Observations \(2\)[\s\S]*forge-observation/,
	);
});

test("friction uses the sample floor and strict demotion boundaries", () => {
	const result = projectBoard(
		{
			rule_stats: [
				{
					rule: "below-floor",
					changes: 19,
					findings: 9,
					total_checks: 9,
					not_useful: 5,
					false_blocks: 2,
				},
				{
					rule: "exact-10-pct",
					changes: 20,
					findings: 20,
					total_checks: 20,
					not_useful: 2,
					false_blocks: 0,
				},
				{
					rule: "exact-2-per-100",
					changes: 100,
					findings: 100,
					total_checks: 100,
					not_useful: 0,
					false_blocks: 2,
				},
			],
		},
		"2026-11-23T16:00:00Z",
	);
	assert.deepEqual(
		result.friction?.map(
			({
				rule,
				not_useful_pct,
				false_blocks_per_100,
				flagged_for_demotion,
			}) => ({
				rule,
				not_useful_pct,
				false_blocks_per_100,
				flagged_for_demotion,
			}),
		),
		[
			{
				rule: "below-floor",
				not_useful_pct: 55.6,
				false_blocks_per_100: 22.2,
				flagged_for_demotion: false,
			},
			{
				rule: "exact-10-pct",
				not_useful_pct: 10,
				false_blocks_per_100: 0,
				flagged_for_demotion: false,
			},
			{
				rule: "exact-2-per-100",
				not_useful_pct: 0,
				false_blocks_per_100: 2,
				flagged_for_demotion: false,
			},
		],
	);
});

test("flow uses the half-open 30-day window and exact cost and autonomy rules", () => {
	const empty = projectBoard(
		{
			work_outcomes: [
				{
					work: "CP-001",
					lane: "quick",
					created_at: "2026-10-15T00:00:00Z",
					verified_at: "2026-10-30T23:59:59Z",
					endpoint: "checked",
				},
				{
					work: "CP-002",
					lane: "careful",
					created_at: "2026-11-29T20:00:00Z",
					verified_at: "2026-11-30T00:00:00Z",
					endpoint: "checked",
				},
			],
		},
		"2026-11-30T00:00:00Z",
	);
	assert.equal(empty.flow?.verified_per_week_by_lane?.sample_size, 0);
	assert.equal(empty.flow?.lead_time_hours?.median.value, null);
	assert.equal(empty.flow?.lane_mix_quick_express_pct?.value, null);
	assert.deepEqual(empty.flow?.cost, {
		value: null,
		unit: null,
		status: "unavailable",
		source: null,
		sample_size: 0,
	});

	const measured = projectBoard(
		{
			work_outcomes: [
				{
					work: "CP-010",
					lane: "careful",
					created_at: "2026-11-20T00:00:00Z",
					verified_at: "2026-11-21T00:00:00Z",
					endpoint: "checked",
					cost: {
						value: 1.5,
						unit: "USD",
						status: "known",
						source: "runner",
					},
					escapes: [
						{ at: "2026-11-23T00:00:00Z", confirmed: true },
						{ at: "2026-11-25T00:00:00Z", confirmed: false },
					],
					attribution: {
						selection: "agent",
						authorship: "agent",
						review: "agent",
						authorization: "agent",
						release: "agent",
						human_edits: 0,
					},
				},
				{
					work: "CP-011",
					lane: "quick",
					created_at: "2026-11-22T00:00:00Z",
					verified_at: "2026-11-22T12:00:00Z",
					endpoint: "integrated",
					cost: {
						value: 2.5,
						unit: "USD",
						status: "estimated",
						source: "runner",
					},
					attribution: {
						selection: "agent",
						authorship: "agent",
						review: null,
						authorization: "agent",
						release: "agent",
						human_edits: 0,
					},
				},
			],
		},
		"2026-11-30T00:00:00Z",
	);
	assert.deepEqual(measured.flow?.cost, {
		value: 2,
		unit: "USD",
		status: "estimated",
		source: "runner",
		sample_size: 2,
	});
	assert.deepEqual(measured.flow?.escapes, {
		value: 0,
		unit: "changes",
		sample_size: 1,
	});
	assert.deepEqual(measured.flow?.autonomy_share, {
		value: 100,
		unit: "percent",
		sample_size: 1,
	});
});

test("flow rejects incomparable costs and preserves queue and area records", () => {
	const result = projectBoard(
		{
			repository: "tenet",
			branch: "main",
			rev: "9f3c2e1",
			level: "protect",
			decision_queue: [
				{
					request_id: "sha256:aaaa",
					work: "CP-0050",
					target: "AB-2",
					decision_kind: "approve",
					actor_eligible: true,
					expires_at: "2026-11-24T16:00:00Z",
				},
			],
			review_queue: [
				{
					work: "CP-0050",
					judge: "code-judge",
					round: 1,
					status: "incomplete",
					requires_human: true,
				},
			],
			areas: [
				{
					name: "kernel",
					owner: "ved",
					promises: ["P-1"],
					health: "holding",
					readiness: "ready",
					quarantined: false,
					waivers: [],
				},
			],
			work_outcomes: [
				{
					work: "CP-020",
					lane: "quick",
					created_at: "2026-11-20T00:00:00Z",
					verified_at: "2026-11-21T00:00:00Z",
					endpoint: "checked",
					cost: {
						value: 1,
						unit: "USD",
						status: "known",
						source: "runner",
					},
				},
				{
					work: "CP-021",
					lane: "quick",
					created_at: "2026-11-22T00:00:00Z",
					verified_at: "2026-11-23T00:00:00Z",
					endpoint: "checked",
					cost: {
						value: 500,
						unit: "tokens",
						status: "known",
						source: "local",
					},
				},
			],
		},
		"2026-11-30T00:00:00Z",
	);
	assert.deepEqual(result.flow?.cost, {
		value: null,
		unit: null,
		status: "unavailable",
		source: null,
		sample_size: 0,
	});
	assert.equal(result.decision_queue?.length, 1);
	assert.equal(result.review_queue?.length, 1);
	assert.equal(result.areas?.length, 1);
});

test("v1 string arrays validate and normalize to alpha.1 objects", async () => {
	const legacy = normalizeBoard({
		schema_version: 1,
		as_of: "2026-11-23T16:00:00Z",
		read: { main: "9f3c2e1", branches: [], records: null },
		specs: [],
		pending_blessings: [],
		spec_debt: [],
		conflicts: ["pr-11"],
		decision_queue: ["sha256:999"],
		review_queue: ["pr-12"],
		active_runs: ["CP-0050"],
	});
	assert.deepEqual(legacy.conflicts, [{ work: "pr-11", heads: null }]);
	assert.deepEqual(legacy.decision_queue, [{ request_id: "sha256:999" }]);
	assert.deepEqual(legacy.review_queue, [{ work: "pr-12" }]);
	assert.deepEqual(legacy.active_runs, [{ work: "CP-0050" }]);

	const schema = JSON.parse(
		await readFile(path.join(process.cwd(), "kit", "schemas", "board.json"), "utf8"),
	);
	const ajv = new Ajv2020({ allErrors: true, strict: true });
	addFormats(ajv);
	const validate = ajv.compile(schema);
	assert.equal(
		validate({
			schema_version: 1,
			as_of: "2026-11-23T16:00:00Z",
			read: { main: "9f3c2e1", branches: [], records: null },
			specs: [],
			pending_blessings: [],
			spec_debt: [],
			conflicts: ["pr-11"],
			decision_queue: ["sha256:999"],
			review_queue: ["pr-12"],
			active_runs: ["CP-0050"],
		}),
		true,
		JSON.stringify(validate.errors),
	);
});

test("renderBoard orders sections, renders specs and emits self-contained HTML", () => {
	const board = projectBoard(
		{
			repository: "tenet",
			branch: "main",
			rev: "9f3c2e1",
			level: "protect",
			works: [
				{
					id: "pr-7",
					title: "Blocked retry fix",
					lane: "careful",
					station: "verify",
					status: "blocked",
					changed_since_rev: true,
				},
			],
			decision_queue: [
				{
					request_id: "request-1",
					work: "pr-7",
					decision_kind: "approve",
					actor_eligible: true,
				},
			],
			specs: [
				{
					path: "tenet/specs/prd.md",
					section: "requirements",
					level: "L1",
					state: "blessed",
					flags: [],
					recorded: "self",
					open_conflicts: ["CF-1"],
					open_questions: ["Q-1"],
				},
			],
			rule_stats: [
				{
					rule: "citations-valid",
					changes: 20,
					findings: 1,
					total_checks: 20,
					not_useful: 1,
				},
			],
		},
		"2026-11-23T16:00:00Z",
	);
	const rendered = renderBoard(board);
	const sections = [
		"Waiting for you (1)",
		"Blocked (1)",
		"Changed since you looked (1)",
		"Friction (1)",
		"Flow",
	];
	let previous = -1;
	for (const section of sections) {
		const position = rendered.markdown.indexOf(section);
		assert.ok(position > previous);
		previous = position;
	}
	assert.match(
		rendered.markdown,
		/tenet\/specs\/prd\.md\n {2}requirements[\s\S]*Open conflicts: CF-1[\s\S]*Open questions: Q-1/,
	);
	assert.match(rendered.markdown, /^tenet · main 9f3c2e1 · level protect\n/);
	assert.doesNotMatch(rendered.markdown, /\r/);
	assert.match(rendered.html, /^<!doctype html>/);
	assert.doesNotMatch(rendered.html, /https?:\/\/|<script|<link\b/i);
});

test("publication writes both generated views without staging them", async (t) => {
	const repository = await tmpRepo("board-publish");
	t.after(repository.cleanup);
	const board: Board = projectBoard(
		{ repository: path.basename(repository.path), branch: "main", rev: "9f3c2e1" },
		"2026-11-23T16:00:00Z",
	);
	const published = await publishBoard(repository.path, board);
	assert.deepEqual(published, ["now.md", "now.html"]);
	assert.match(await readFile(path.join(repository.path, "now.md"), "utf8"), /No active work items\./);
	assert.match(await readFile(path.join(repository.path, "now.html"), "utf8"), /^<!doctype html>/);
	assert.equal(repository.git(["status", "--short"]).trim(), "?? now.html\n?? now.md");
});

test("board refuses offline fetch and invalid since refs with usage codes", async (t) => {
	const repository = await tmpRepo("board-command-errors");
	t.after(repository.cleanup);
	await repository.write(
		"tenet.yaml",
		`${JSON.stringify({
			standard: "0.1.0-alpha.0",
			kit_path: "kit",
			paths: { records: "tenet" },
			level: "observe",
			specs: { id_prefix: "R", documents: [] },
			owners: [],
		}, null, 2)}\n`,
	);
	repository.git(["add", "."]);
	repository.git(["commit", "-m", "fixture"]);

	const stdout: string[] = [];
	const offline = await run(["board", "--fetch", "--offline", "--json"], {
		cwd: repository.path,
		stdout: { write: (value) => stdout.push(String(value)) },
		stderr: { write: () => undefined },
	});
	assert.equal(offline, 3);
	assert.match(stdout.join(""), /TN-ENV-OFFLINE/);

	stdout.length = 0;
	const invalid = await run(
		["board", "--since", "refs/heads/does-not-exist", "--json"],
		{
			cwd: repository.path,
			stdout: { write: (value) => stdout.push(String(value)) },
			stderr: { write: () => undefined },
		},
	);
	assert.equal(invalid, 2);
	assert.match(stdout.join(""), /TN-USAGE-REF/);
});
