import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import formatsModule from "ajv-formats";
import { writeRefFiles } from "../../../dist/core/git.js";
import { jcs } from "../../../dist/core/hash.js";
import { boardCommand } from "../../../dist/commands/board.js";
import {
	durabilityView,
	emptyDurabilityState,
	reduceDurability,
	renderDurability,
	type DurabilityAttribution,
	type DurabilityReceipt,
	type DurabilityState,
} from "../../../dist/verify/health/durability.js";
import {
	readDurabilityEvidence,
	readDurabilityHistory,
	resolveDurabilityHead,
} from "../../../dist/verify/health/durability-history.js";

const fixturesRoot = path.resolve("pkg/conformance/health-cp-0060");
const fixtureNames = readdirSync(fixturesRoot, { withFileTypes: true })
	.filter((entry) => entry.isDirectory())
	.map(({ name }) => name)
	.sort();

assert.equal(fixtureNames.length, 12);

type FixtureLine = {
	line: number;
	origin_commit: string;
	integrated_at: string | null;
	attribution_revision?: string;
};

type FixtureChange = {
	line: number;
	origin_commit: string;
	rewritten_at?: string;
	reverted_at?: string;
	old_path?: string;
	path?: string;
};

type FixtureCohort = {
	work_id: string | null;
	agent_definition: string | null;
	work_type: string | null;
	origin_commit: string;
	integrated_at: string | null;
	late_receipt_at?: string;
	attribution_revision?: string;
	path?: string;
	changed_lines?: number;
	commit_count?: number;
	open_lines: FixtureLine[];
	late_attribution?: {
		agent_definition: string | null;
		attribution_revision: string;
		effective_at: string;
	};
};

type FixtureInput = {
	operation: "durability-cohort";
	as_of: string;
	cohorts: FixtureCohort[];
	rewrites: FixtureChange[];
	reverts: FixtureChange[];
};

type FixtureExpected = {
	status: string;
	rewritten: number;
	reverted: number;
	uncertain_lines: number;
	cohort_count: number;
	late_receipt_applied?: boolean;
	reclassified?: boolean;
	rename_rewrite?: boolean;
};

function json<T>(filename: string): T {
	return JSON.parse(readFileSync(filename, "utf8")) as T;
}

function fixtureInput(name: string): FixtureInput {
	return json<FixtureInput>(path.join(fixturesRoot, name, "input.json"));
}

function fixtureExpected(name: string): FixtureExpected {
	return json<FixtureExpected>(path.join(fixturesRoot, name, "expected.json"));
}

function fakeCommit(index: number): string {
	return (index + 1).toString(16).padStart(40, "0");
}

function fixtureState(name: string): {
	state: DurabilityState;
	receipts: DurabilityReceipt[];
	attribution: DurabilityAttribution[];
} {
	const input = fixtureInput(name);
	const state = emptyDurabilityState(input.as_of);
	const receipts: DurabilityReceipt[] = [];
	const attribution: DurabilityAttribution[] = [];
	const changedCommits = new Set<string>();
	for (const [cohortIndex, cohort] of input.cohorts.entries()) {
		const commit = String(cohort.origin_commit);
		const fallback =
			cohort.integrated_at ??
			(cycleDate(cohort.late_receipt_at, 14));
		state.commits[commit] = {
			integrated_at: new Date(fallback).toISOString(),
			time_source: "git",
			work_id: cohort.work_id ?? null,
			agent_definition: cohort.agent_definition ?? null,
			work_type: cohort.work_type ?? null,
			attribution_revision: cohort.attribution_revision ?? null,
		};
		const filename = cohort.path ?? `src/fixture-${String(cohortIndex)}.ts`;
		state.open_lines[filename] = (cohort.open_lines ?? []).map(
			(line) => ({
				line: line.line,
				origin_commit: commit,
				origin_path: filename,
				origin_line: line.line,
				integrated_at: new Date(fallback).toISOString(),
			}),
		);
		state.processed_head = commit;
		if (cohort.late_receipt_at) {
			receipts.push({
				integration_commit: commit,
				work_id: cohort.work_id ?? null,
				integrated_at: cohort.late_receipt_at,
			});
		}
		if (cohort.late_attribution) {
			attribution.push({
				integration_commit: commit,
				work_id: cohort.work_id ?? null,
				agent_definition: cohort.late_attribution.agent_definition ?? null,
				work_type: cohort.work_type ?? null,
				attribution_revision: cohort.late_attribution.attribution_revision,
			});
		}
		const lineRevisions = new Set(
			(cohort.open_lines ?? [])
				.map((line) => line.attribution_revision)
				.filter((revision): revision is string => typeof revision === "string"),
		);
		if (
			typeof cohort.attribution_revision === "string" &&
			[...lineRevisions].some(
				(revision) => revision !== cohort.attribution_revision,
			)
		) {
			attribution.push(
				{
					integration_commit: commit,
					work_id: cohort.work_id ?? null,
					agent_definition: cohort.agent_definition ?? null,
					work_type: cohort.work_type ?? null,
					attribution_revision: cohort.attribution_revision,
				},
				...[
					...lineRevisions,
				].map((revision) => ({
					integration_commit: commit,
					work_id: cohort.work_id ?? null,
					agent_definition: "human",
					work_type: cohort.work_type ?? null,
					attribution_revision: revision,
				})),
			);
		}
		if (name === "n01-incomplete-span") {
			state.gaps.push({
				from_commit: "",
				to_commit: commit,
				path: null,
				reason: "missing-span",
				uncertain_lines: null,
			});
		}
		if ((cohort.changed_lines ?? 0) > 20_000) {
			state.gaps.push({
				from_commit: commit,
				to_commit: commit,
				path: cohort.path ?? filename,
				reason: "oversize-path",
				uncertain_lines: cohort.changed_lines ?? 0,
			});
		}
		for (const [changeIndex, change] of [
			...input.rewrites.map((item) => ({ ...item, kind: "rewritten" as const })),
			...input.reverts.map((item) => ({ ...item, kind: "reverted" as const })),
		].entries()) {
			if (change.origin_commit !== commit) continue;
			const changedIn = fakeCommit(cohortIndex * 20 + changeIndex);
			state.commits[changedIn] ??= {
				integrated_at: new Date(
					change.rewritten_at ?? change.reverted_at,
				).toISOString(),
				time_source: "git",
				work_id: null,
				agent_definition: null,
				work_type: null,
				attribution_revision: null,
			};
			changedCommits.add(changedIn);
			state.outcomes.push({
				origin_commit: commit,
				origin_path: filename,
				origin_line: change.line,
				changed_in: changedIn,
				kind: change.kind,
			});
		}
	}
	assert.ok(changedCommits.size <= input.rewrites.length + input.reverts.length);
	return { state, receipts, attribution };
}

function cycleDate(anchor: string | undefined, daysLater: number): string {
	const date = new Date(anchor ?? "2026-10-29T12:00:00Z");
	date.setUTCDate(date.getUTCDate() + daysLater);
	return date.toISOString();
}

function total(
	cohorts: ReturnType<typeof reduceDurability>["cohorts"],
	field: "eligible_lines" | "rewritten_lines" | "reverted_lines",
): number {
	return cohorts.reduce((sum, cohort) => sum + cohort[field], 0);
}

function uncertain(
	cohorts: ReturnType<typeof reduceDurability>["cohorts"],
): number | null {
	return cohorts.some((cohort) => cohort.uncertain_lines === null)
		? null
		: cohorts.reduce(
				(sum, cohort) => sum + (cohort.uncertain_lines ?? 0),
				0,
			);
}

for (const name of fixtureNames) {
	test(`[R-178] independent fixture ${name}`, () => {
		const input = fixtureInput(name);
		const expected = fixtureExpected(name);
		const { state, receipts, attribution } = fixtureState(name);
		const reduction = reduceDurability(
			state,
			receipts,
			attribution,
			input.as_of,
		);
		const view = durabilityView(reduction);

		assert.deepEqual(expected, fixtureExpected(name), "fixture remains read-only");
		assert.equal(total(view.cohorts, "rewritten_lines"), expected.rewritten);
		assert.equal(total(view.cohorts, "reverted_lines"), expected.reverted);

		if (name === "n01-incomplete-span") {
			assert.equal(view.complete, false);
			assert.equal(uncertain(view.cohorts), null);
			assert.equal(view.gaps[0]?.reason, "missing-span");
		} else if (name === "n02-oversize-touched-path") {
			assert.equal(view.complete, false);
			assert.equal(uncertain(view.cohorts), 20_001);
			assert.equal(view.gaps[0]?.reason, "oversize-path");
		} else if (name === "n03-conflicting-attribution") {
			assert.equal(view.complete, false);
			assert.equal(uncertain(view.cohorts), 1);
			assert.equal(view.gaps[0]?.reason, "attribution-conflict");
		} else if (name === "p04-delayed-integration") {
			assert.equal(view.complete, true);
			assert.equal(total(view.cohorts, "eligible_lines"), 1);
			assert.equal(reduction.state.commits["1111"]?.time_source, "receipt");
		} else if (name === "p05-delayed-human-agent-backfill") {
			assert.equal(view.complete, true);
			assert.equal(view.cohorts[0]?.agent_definition, "builder");
			assert.equal(reduction.state.commits["2222"]?.attribution_revision, "agent");
		} else if (name === "p07-over250-commits") {
			assert.equal(view.complete, true);
			assert.equal(total(view.cohorts, "eligible_lines"), 1);
		} else {
			assert.equal(view.complete, true);
			assert.equal(total(view.cohorts, "eligible_lines"), expected.cohort_count);
			assert.equal(uncertain(view.cohorts), expected.uncertain_lines);
		}
	});
}

test("[R-178] delayed evidence is idempotent and RFC 8785 replay is stable", () => {
	const { state, receipts, attribution } = fixtureState(
		"p05-delayed-human-agent-backfill",
	);
	const full = reduceDurability(
		state,
		receipts,
		attribution,
		"2026-12-08T12:00:00Z",
	);
	const incremental = reduceDurability(
		full.state,
		receipts,
		attribution,
		"2026-12-08T12:00:00Z",
	);
	assert.equal(
		jcs({ cohorts: full.cohorts, gaps: full.gaps }),
		jcs({ cohorts: incremental.cohorts, gaps: incremental.gaps }),
	);
});

test("[R-178] later attribution resolution clears replay gaps deterministically", () => {
	const asOf = "2026-12-08T12:00:00Z";
	const { state } = fixtureState("n03-conflicting-attribution");
	const heads: DurabilityAttribution[] = [
		{
			integration_commit: "ffffffff",
			work_id: "CP-0060-N03",
			agent_definition: "human",
			work_type: "fix",
			attribution_revision: "rev-human",
		},
		{
			integration_commit: "ffffffff",
			work_id: "different-work-id",
			agent_definition: "builder",
			work_type: "fix",
			attribution_revision: "rev-agent",
		},
	];
	const conflicted = reduceDurability(state, [], heads, asOf);
	assert.equal(conflicted.gaps[0]?.reason, "attribution-conflict");
	const resolved = [
		...heads,
		{
			integration_commit: "ffffffff",
			work_id: "CP-0060-N03",
			agent_definition: "builder",
			work_type: "fix",
			attribution_revision: "rev-resolved",
			supersedes: ["rev-human", "rev-agent"],
		},
	] satisfies DurabilityAttribution[];
	const incremental = reduceDurability(conflicted.state, [], resolved, asOf);
	const full = reduceDurability(state, [], resolved, asOf);
	assert.equal(
		jcs({ cohorts: incremental.cohorts, gaps: incremental.gaps }),
		jcs({ cohorts: full.cohorts, gaps: full.gaps }),
	);
	assert.equal(incremental.gaps.length, 0);
});

test("[R-178] unknown uncertain counts absorb numeric gaps in sorted order", () => {
	const { state } = fixtureState("n02-oversize-touched-path");
	state.gaps.push({
		from_commit: "",
		to_commit: "",
		path: null,
		reason: "missing-span",
		uncertain_lines: null,
	});
	const left = reduceDurability(state, [], [], "2026-12-08T12:00:00Z");
	state.gaps.reverse();
	const right = reduceDurability(state, [], [], "2026-12-08T12:00:00Z");
	assert.equal(uncertain(left.cohorts), null);
	assert.equal(
		jcs({ cohorts: left.cohorts, gaps: left.gaps }),
		jcs({ cohorts: right.cohorts, gaps: right.gaps }),
	);
});

test("[R-178] oversize lineage is counted once across later rewrites", () => {
	const state = emptyDurabilityState("2026-12-08T12:00:00Z");
	state.commits.aaaa = {
		integrated_at: "2026-10-20T12:00:00.000Z",
		time_source: "git",
		work_id: "oversize",
		agent_definition: "builder",
		work_type: "fix",
		attribution_revision: null,
	};
	state.commits.bbbb = {
		integrated_at: "2026-10-25T12:00:00.000Z",
		time_source: "git",
		work_id: null,
		agent_definition: null,
		work_type: null,
		attribution_revision: null,
	};
	state.open_lines["new-name.txt"] = [{
		line: 2,
		origin_commit: "aaaa",
		origin_path: "old-name.txt",
		origin_line: 2,
		integrated_at: "2026-10-20T12:00:00.000Z",
	}];
	state.outcomes.push({
		origin_commit: "aaaa",
		origin_path: "old-name.txt",
		origin_line: 1,
		changed_in: "bbbb",
		kind: "rewritten",
	});
	state.gaps = [
		{
			from_commit: "",
			to_commit: "aaaa",
			path: "old-name.txt",
			reason: "oversize-path",
			uncertain_lines: 2,
		},
		{
			from_commit: "aaaa",
			to_commit: "bbbb",
			path: "old-name.txt",
			reason: "oversize-path",
			uncertain_lines: 1,
		},
	];
	const result = reduceDurability(
		state,
		[],
		[],
		"2026-12-08T12:00:00Z",
	);
	assert.equal(uncertain(result.cohorts), 2);
	assert.equal(total(result.cohorts, "rewritten_lines"), 0);
});

test("[R-178] oversize uncertainty stays path-scoped and window-bounded", () => {
	const base = emptyDurabilityState("2026-12-08T12:00:00Z");
	base.commits.aaaa = {
		integrated_at: "2026-10-20T12:00:00.000Z",
		time_source: "git",
		work_id: "mixed",
		agent_definition: "builder",
		work_type: "fix",
		attribution_revision: null,
	};
	base.commits.bbbb = {
		integrated_at: "2026-10-25T12:00:00.000Z",
		time_source: "git",
		work_id: null,
		agent_definition: null,
		work_type: null,
		attribution_revision: null,
	};
	base.open_lines["big.txt"] = [{
		line: 1,
		origin_commit: "aaaa",
		origin_path: "big.txt",
		origin_line: 1,
		integrated_at: "2026-10-20T12:00:00.000Z",
	}];
	base.open_lines["small.ts"] = [];
	base.outcomes.push({
		origin_commit: "aaaa",
		origin_path: "small.ts",
		origin_line: 1,
		changed_in: "bbbb",
		kind: "rewritten",
	});
	base.gaps.push({
		from_commit: "",
		to_commit: "aaaa",
		path: "big.txt",
		reason: "oversize-path",
		uncertain_lines: 1,
	});
	const mixed = reduceDurability(
		base,
		[],
		[],
		"2026-12-08T12:00:00Z",
	);
	assert.equal(total(mixed.cohorts, "rewritten_lines"), 1);
	assert.equal(uncertain(mixed.cohorts), 1);

	const deleted = JSON.parse(JSON.stringify(base)) as DurabilityState;
	delete deleted.open_lines["big.txt"];
	deleted.gaps = [{
		from_commit: "aaaa",
		to_commit: "bbbb",
		path: "big.txt",
		reason: "oversize-path",
		uncertain_lines: 1,
	}];
	deleted.outcomes.push({
		origin_commit: "aaaa",
		origin_path: "big.txt",
		origin_line: 1,
		changed_in: "bbbb",
		kind: "rewritten",
	});
	const deletedView = reduceDurability(
		deleted,
		[],
		[],
		"2026-12-08T12:00:00Z",
	);
	assert.equal(total(deletedView.cohorts, "rewritten_lines"), 1);
	assert.equal(uncertain(deletedView.cohorts), 1);

	const late = JSON.parse(JSON.stringify(base)) as DurabilityState;
	late.commits.bbbb!.integrated_at = "2026-12-01T12:00:00.000Z";
	late.open_lines["big.txt"] = [];
	late.outcomes = [{
		origin_commit: "aaaa",
		origin_path: "big.txt",
		origin_line: 1,
		changed_in: "bbbb",
		kind: "rewritten",
	}];
	late.gaps = [{
		from_commit: "aaaa",
		to_commit: "bbbb",
		path: "big.txt",
		reason: "oversize-path",
		uncertain_lines: 1,
	}];
	const lateView = reduceDurability(
		late,
		[],
		[],
		"2026-12-08T12:00:00Z",
	);
	assert.equal(uncertain(lateView.cohorts), 0);
});

test("[R-178] overlapping gap causes count each origin once", () => {
	const { state } = fixtureState("n02-oversize-touched-path");
	const commit = state.commits["eeeeeeee"];
	assert.ok(commit);
	state.open_lines["src/oversize.ts"] = [
		{
			line: 1,
			origin_commit: "eeeeeeee",
			origin_path: "src/oversize.ts",
			origin_line: 1,
			integrated_at: commit.integrated_at,
		},
		{
			line: 2,
			origin_commit: "eeeeeeee",
			origin_path: "src/oversize.ts",
			origin_line: 2,
			integrated_at: commit.integrated_at,
		},
	];
	state.gaps[0]!.uncertain_lines = 2;
	const result = reduceDurability(
		state,
		[],
		[
			{
				integration_commit: "eeeeeeee",
				work_id: "first",
				agent_definition: "human",
				work_type: "feature",
				attribution_revision: "human",
			},
			{
				integration_commit: "eeeeeeee",
				work_id: "second",
				agent_definition: "builder",
				work_type: "feature",
				attribution_revision: "agent",
			},
		],
		"2026-12-08T12:00:00Z",
	);
	assert.equal(total(result.cohorts, "eligible_lines"), 2);
	assert.equal(uncertain(result.cohorts), 2);
});

test("[R-178] state validates against the provisional schema", () => {
	const state = emptyDurabilityState("2026-12-08T12:00:00Z");
	const schema = json(
		path.resolve("src/verify/health/durability-state.json"),
	);
	const ajv = new Ajv2020({ allErrors: true, strict: true });
	const addFormats = formatsModule as unknown as (instance: Ajv2020) => Ajv2020;
	addFormats(ajv);
	const validate = ajv.compile(schema);
	assert.equal(validate(state), true, JSON.stringify(validate.errors));
});

type GitRepo = {
	cwd: string;
	git: (args: string[], options?: { date?: string; input?: string }) => string;
	commit: (message: string, date: string, allowEmpty?: boolean) => string;
	close: () => void;
};

function repo(): GitRepo {
	const cwd = mkdtempSync(path.join(tmpdir(), "tenet-durability-"));
	const git = (
		args: string[],
		options: { date?: string; input?: string } = {},
	) =>
		execFileSync("git", args, {
			cwd,
			input: options.input,
			encoding: "utf8",
			env: {
				...process.env,
				...(options.date
					? {
							GIT_AUTHOR_DATE: options.date,
							GIT_COMMITTER_DATE: options.date,
						}
					: {}),
			},
		}).trim();
	git(["init", "-q"]);
	git(["symbolic-ref", "HEAD", "refs/heads/main"]);
	git(["config", "user.name", "Durability Test"]);
	git(["config", "user.email", "durability@example.test"]);
	return {
		cwd,
		git,
		commit(message, date, allowEmpty = false) {
			git(
				[
					"commit",
					"-q",
					...(allowEmpty ? ["--allow-empty"] : []),
					"-m",
					message,
				],
				{ date },
			);
			return git(["rev-parse", "HEAD"]);
		},
		close() {
			rmSync(cwd, { recursive: true, force: true });
		},
	};
}

test("[R-178] real git rename lineage and incremental replay agree", async () => {
	const subject = repo();
	try {
		writeFileSync(path.join(subject.cwd, "old.txt"), "stable\n");
		subject.git(["add", "old.txt"]);
		subject.commit("root", "2026-08-01T12:00:00Z");
		writeFileSync(path.join(subject.cwd, "old.txt"), "stable\norigin\n");
		subject.git(["add", "old.txt"]);
		const origin = subject.commit("origin", "2026-10-20T12:00:00Z");
		const first = await readDurabilityHistory({
			cwd: subject.cwd,
			head: origin,
			asOf: "2026-12-08T12:00:00Z",
		});
		subject.git(["mv", "old.txt", "new.txt"]);
		writeFileSync(path.join(subject.cwd, "new.txt"), "stable\nrewritten\n");
		subject.git(["add", "new.txt"]);
		const head = subject.commit("rename and rewrite", "2026-10-25T12:00:00Z");
		const full = await readDurabilityHistory({
			cwd: subject.cwd,
			head,
			asOf: "2026-12-08T12:00:00Z",
		});
		const incremental = await readDurabilityHistory({
			cwd: subject.cwd,
			head,
			asOf: "2026-12-08T12:00:00Z",
			state: first,
		});
		assert.ok(full.open_lines["new.txt"]);
		assert.equal(
			full.outcomes.some(
				(outcome) =>
					outcome.origin_commit === origin &&
					outcome.kind === "rewritten",
			),
			true,
		);
		assert.equal(full.gaps.length, 0);
		const fullView = reduceDurability(
			full,
			[],
			[],
			"2026-12-08T12:00:00Z",
		);
		const incrementalView = reduceDurability(
			incremental,
			[],
			[],
			"2026-12-08T12:00:00Z",
		);
		assert.equal(
			jcs({ cohorts: fullView.cohorts, gaps: fullView.gaps }),
			jcs({ cohorts: incrementalView.cohorts, gaps: incrementalView.gaps }),
		);
	} finally {
		subject.close();
	}
});

test("[R-178] exact inverse revert is distinguished from rewrite", async () => {
	const subject = repo();
	try {
		writeFileSync(path.join(subject.cwd, "file.txt"), "base\n");
		subject.git(["add", "file.txt"]);
		subject.commit("root", "2026-08-01T12:00:00Z");
		writeFileSync(path.join(subject.cwd, "file.txt"), "base\norigin\n");
		subject.git(["add", "file.txt"]);
		const origin = subject.commit("origin", "2026-10-20T12:00:00Z");
		const result = subject.git(["revert", "--no-edit", origin], {
			date: "2026-10-25T12:00:00Z",
		});
		assert.ok(result);
		const head = subject.git(["rev-parse", "HEAD"]);
		const state = await readDurabilityHistory({
			cwd: subject.cwd,
			head,
			asOf: "2026-12-08T12:00:00Z",
		});
		assert.equal(
			state.outcomes.some(
				(outcome) =>
					outcome.origin_commit === origin && outcome.kind === "reverted",
			),
			true,
		);
	} finally {
		subject.close();
	}
});

test("[R-178] pure insertions and deletions preserve positive line mapping", async () => {
	const subject = repo();
	try {
		writeFileSync(path.join(subject.cwd, "file.txt"), "one\ntwo\nthree\n");
		subject.git(["add", "file.txt"]);
		subject.commit("root", "2026-10-20T12:00:00Z");
		writeFileSync(
			path.join(subject.cwd, "file.txt"),
			"one\ntwo\ninserted\nthree\n",
		);
		subject.git(["add", "file.txt"]);
		const inserted = subject.commit(
			"insert middle",
			"2026-10-25T12:00:00Z",
		);
		const insertionState = await readDurabilityHistory({
			cwd: subject.cwd,
			head: inserted,
			asOf: "2026-12-08T12:00:00Z",
		});
		assert.deepEqual(
			insertionState.open_lines["file.txt"]?.map(({ line }) => line),
			[1, 2, 3, 4],
		);
		writeFileSync(
			path.join(subject.cwd, "file.txt"),
			"two\ninserted\nthree\n",
		);
		subject.git(["add", "file.txt"]);
		const deleted = subject.commit(
			"delete first line",
			"2026-10-26T12:00:00Z",
		);
		const deletionState = await readDurabilityHistory({
			cwd: subject.cwd,
			head: deleted,
			asOf: "2026-12-08T12:00:00Z",
		});
		assert.deepEqual(
			deletionState.open_lines["file.txt"]?.map(({ line }) => line),
			[1, 2, 3],
		);
		assert.equal(
			(deletionState.open_lines["file.txt"] ?? []).every(({ line }) => line >= 1),
			true,
		);
	} finally {
		subject.close();
	}
});

test("[R-178] overlapping renames preserve each pre-commit origin", async () => {
	const subject = repo();
	try {
		writeFileSync(path.join(subject.cwd, "a.txt"), "A\n");
		writeFileSync(path.join(subject.cwd, "b.txt"), "B\n");
		subject.git(["add", "a.txt", "b.txt"]);
		subject.commit("two origins", "2026-10-20T12:00:00Z");
		writeFileSync(path.join(subject.cwd, "a.txt"), "B\n");
		writeFileSync(path.join(subject.cwd, "b.txt"), "A\n");
		subject.git(["add", "a.txt", "b.txt"]);
		const head = subject.commit("swap paths", "2026-10-25T12:00:00Z");
		const state = await readDurabilityHistory({
			cwd: subject.cwd,
			head,
			asOf: "2026-12-08T12:00:00Z",
		});
		const origins = [state.open_lines["a.txt"], state.open_lines["b.txt"]]
			.map((lines) => lines?.[0]?.origin_path);
		assert.deepEqual(origins.sort(), ["a.txt", "b.txt"]);
	} finally {
		subject.close();
	}
});

test("[R-178] type changes do not resurrect removed lines", async () => {
	const subject = repo();
	try {
		writeFileSync(
			path.join(subject.cwd, "file.txt"),
			"one\ntwo\nthree\n",
		);
		subject.git(["add", "file.txt"]);
		subject.commit("regular file", "2026-10-20T12:00:00Z");
		const blob = subject.git(["hash-object", "-w", "--stdin"], {
			input: "target\n",
		});
		subject.git([
			"update-index",
			"--add",
			"--cacheinfo",
			`120000,${blob},file.txt`,
		]);
		const head = subject.commit("file becomes symlink", "2026-10-25T12:00:00Z");
		const state = await readDurabilityHistory({
			cwd: subject.cwd,
			head,
			asOf: "2026-12-08T12:00:00Z",
		});
		assert.equal(state.open_lines["file.txt"]?.length, 1);
		assert.equal(state.open_lines["file.txt"]?.[0]?.origin_commit, head);
		assert.equal(
			state.outcomes.filter((outcome) => outcome.changed_in === head).length,
			3,
		);
	} finally {
		subject.close();
	}
});

test("[R-178] history pagination consumes more than 250 commits", async () => {
	const subject = repo();
	try {
		const lines = ["commit refs/heads/main", "mark :1"];
		lines.push(
			"author Test <test@example.test> 1791158400 +0000",
			"committer Test <test@example.test> 1791158400 +0000",
			"data 4",
			"root",
		);
		let previous = 1;
		for (let mark = 2; mark <= 252; mark += 1) {
			lines.push(
				"",
				"commit refs/heads/main",
				`mark :${String(mark)}`,
				"author Test <test@example.test> 1791158400 +0000",
				"committer Test <test@example.test> 1791158400 +0000",
				"data 5",
				"empty",
				`from :${String(previous)}`,
			);
			previous = mark;
		}
		lines.push("");
		subject.git(["fast-import", "--quiet"], { input: `${lines.join("\n")}\n` });
		const head = subject.git(["rev-parse", "refs/heads/main"]);
		const state = await readDurabilityHistory({
			cwd: subject.cwd,
			head,
			asOf: "2026-12-08T12:00:00Z",
		});
		assert.equal(state.processed_head, head);
		const commits = Object.keys(state.commits);
		assert.equal(commits.length, 252);
		assert.equal(commits[commits.length - 1], head);
		assert.equal(Boolean(state.commits[head]), true);
		assert.equal(state.gaps.length, 0);
	} finally {
		subject.close();
	}
});

test("[R-178] oversize path emits a gap at 20,001 logical lines", async () => {
	const subject = repo();
	try {
		const content = `${"line\n".repeat(20_001)}`;
		writeFileSync(path.join(subject.cwd, "large.txt"), content);
		subject.git(["add", "large.txt"]);
		const head = subject.commit("oversize", "2026-10-20T12:00:00Z");
		const state = await readDurabilityHistory({
			cwd: subject.cwd,
			head,
			asOf: "2026-12-08T12:00:00Z",
		});
		assert.deepEqual(
			state.gaps.map(({ reason, uncertain_lines }) => ({
				reason,
				uncertain_lines,
			})),
			[{ reason: "oversize-path", uncertain_lines: 20_001 }],
		);
		assert.equal(
			uncertain(
				reduceDurability(
					state,
					[],
					[],
					"2026-12-08T12:00:00Z",
				).cohorts,
			),
			20_001,
		);
		writeFileSync(
			path.join(subject.cwd, "large.txt"),
			`${content}after\n`,
		);
		subject.git(["add", "large.txt"]);
		const appended = subject.commit("append", "2026-10-25T12:00:00Z");
		const appendedState = await readDurabilityHistory({
			cwd: subject.cwd,
			head: appended,
			asOf: "2026-12-08T12:00:00Z",
		});
		assert.deepEqual(
			appendedState.gaps
				.map(({ uncertain_lines }) => uncertain_lines)
				.sort((left, right) => (left ?? -1) - (right ?? -1)),
			[1, 20_001],
		);
		assert.equal(
			uncertain(
				reduceDurability(
					appendedState,
					[],
					[],
					"2026-12-08T12:00:00Z",
				).cohorts,
			),
			20_002,
		);
		writeFileSync(
			path.join(subject.cwd, "large.txt"),
			`${content.replace("line\n", "changed\n")}after\n`,
		);
		subject.git(["add", "large.txt"]);
		const replaced = subject.commit("replace one", "2026-10-26T12:00:00Z");
		const replacedState = await readDurabilityHistory({
			cwd: subject.cwd,
			head: replaced,
			asOf: "2026-12-08T12:00:00Z",
		});
		assert.equal(
			replacedState.gaps.find(
				(gap) => gap.to_commit === replaced,
			)?.uncertain_lines,
			1,
		);
	} finally {
		subject.close();
	}
});

test("[R-178] gitlinks and unavailable revert targets remain explicit gaps", async () => {
	const subject = repo();
	try {
		writeFileSync(path.join(subject.cwd, "file.txt"), "base\norigin\n");
		subject.git(["add", "file.txt"]);
		subject.commit("root", "2026-10-20T12:00:00Z");
		const target = subject.git(["rev-parse", "HEAD"]);
		subject.git(["update-index", "--add", "--cacheinfo", `160000,${target},module`]);
		const gitlink = subject.commit("add submodule", "2026-10-21T12:00:00Z");
		writeFileSync(path.join(subject.cwd, "file.txt"), "base\n");
		subject.git(["add", "file.txt"]);
		const head = subject.commit(
			`remove origin\n\nThis reverts commit ${"f".repeat(40)}.`,
			"2026-10-22T12:00:00Z",
		);
		const state = await readDurabilityHistory({
			cwd: subject.cwd,
			head,
			asOf: "2026-12-08T12:00:00Z",
		});
		assert.equal(state.commits[gitlink]?.time_source, "git");
		assert.equal(
			state.gaps.some(
				(gap) =>
					gap.to_commit === gitlink &&
					gap.reason === "binary-lineage" &&
					gap.path === "module",
			),
			true,
		);
		assert.equal(
			state.outcomes.some(
				(outcome) =>
					outcome.origin_commit === target &&
					outcome.changed_in === head &&
					outcome.kind === "rewritten",
			),
			true,
		);
	} finally {
		subject.close();
	}
});

test("[R-178] a non-first-parent processed head forces a disclosed rebuild", async () => {
	const subject = repo();
	try {
		writeFileSync(path.join(subject.cwd, "file.txt"), "base\n");
		subject.git(["add", "file.txt"]);
		const base = subject.commit("root", "2026-10-20T12:00:00Z");
		subject.git(["switch", "-q", "-c", "side"]);
		writeFileSync(path.join(subject.cwd, "side.txt"), "side\n");
		subject.git(["add", "side.txt"]);
		const side = subject.commit("side", "2026-10-21T12:00:00Z");
		subject.git(["switch", "-q", "main"]);
		writeFileSync(path.join(subject.cwd, "main.txt"), "main\n");
		subject.git(["add", "main.txt"]);
		subject.commit("main", "2026-10-22T12:00:00Z");
		subject.git(["merge", "--no-ff", "-q", "-m", "merge side", "side"], {
			date: "2026-10-23T12:00:00Z",
		});
		const head = subject.git(["rev-parse", "HEAD"]);
		const supplied = emptyDurabilityState("2026-12-08T12:00:00Z");
		supplied.processed_head = side;
		supplied.commits[side] = {
			integrated_at: "2026-10-21T12:00:00.000Z",
			time_source: "git",
			work_id: null,
			agent_definition: null,
			work_type: null,
			attribution_revision: null,
		};
		supplied.commits[base] = {
			integrated_at: "2026-10-20T12:00:00.000Z",
			time_source: "git",
			work_id: null,
			agent_definition: null,
			work_type: null,
			attribution_revision: null,
		};
		const state = await readDurabilityHistory({
			cwd: subject.cwd,
			head,
			asOf: "2026-12-08T12:00:00Z",
			state: supplied,
		});
		assert.equal(state.processed_head, head);
		assert.equal(
			state.gaps.some(
				(gap) => gap.reason === "non-ancestor-history-rebuild",
			),
			true,
		);
	} finally {
		subject.close();
	}
});

test("[R-178] integration receipts use Event time and preserve malformed bindings", async () => {
	const subject = repo();
	try {
		writeFileSync(path.join(subject.cwd, "file.txt"), "base\n");
		subject.git(["add", "file.txt"]);
		subject.commit("root", "2026-10-20T12:00:00Z");
		await writeRefFiles(
			"refs/tenet/records",
			{
				"works/W/events/integrated.json": JSON.stringify({
					type: "work.integrated",
					work: "W",
					time: "2026-11-01T12:00:00Z",
				}),
			},
			"record integration evidence",
			{ cwd: subject.cwd },
		);
		const evidence = await readDurabilityEvidence(subject.cwd);
		assert.equal(evidence.integrations.length, 1);
		assert.equal(evidence.integrations[0]?.integrated_at, "2026-11-01T12:00:00Z");
		const head = subject.git(["rev-parse", "HEAD"]);
		const state = await readDurabilityHistory({
			cwd: subject.cwd,
			head,
			asOf: "2026-12-08T12:00:00Z",
		});
		const result = reduceDurability(
			state,
			evidence.integrations,
			evidence.attribution,
			"2026-12-08T12:00:00Z",
		);
		assert.equal(
			result.gaps.some(
				(gap) => gap.reason === "ambiguous-integration-binding",
			),
			true,
		);
	} finally {
		subject.close();
	}
});

test("[R-178] local external diff configuration cannot replace ALG-15", async () => {
	const subject = repo();
	try {
		const previousDiffOpts = process.env.GIT_DIFF_OPTS;
		process.env.GIT_DIFF_OPTS = "-u3";
		writeFileSync(
			path.join(subject.cwd, "file.txt"),
			"one\ntwo\nthree\nfour\n",
		);
		subject.git(["add", "file.txt"]);
		subject.commit("root", "2026-10-20T12:00:00Z");
		writeFileSync(
			path.join(subject.cwd, "file.txt"),
			"ONE\ntwo\nTHREE\nfour\n",
		);
		subject.git(["add", "file.txt"]);
		const head = subject.commit("rewrite", "2026-10-25T12:00:00Z");
		subject.git(["config", "diff.external", "durability-driver-must-not-run"]);
		subject.git(["config", "diff.interHunkContext", "5"]);
		try {
			const state = await readDurabilityHistory({
				cwd: subject.cwd,
				head,
				asOf: "2026-12-08T12:00:00Z",
			});
			assert.equal(state.processed_head, head);
			assert.equal(state.outcomes.length, 2);
			assert.equal(state.gaps.length, 0);
		} finally {
			if (previousDiffOpts === undefined) delete process.env.GIT_DIFF_OPTS;
			else process.env.GIT_DIFF_OPTS = previousDiffOpts;
		}
	} finally {
		subject.close();
	}
});

test("[R-178] public board durability renderer and JSON share one view", async () => {
	const subject = repo();
	try {
		writeFileSync(path.join(subject.cwd, "file.txt"), "one\n");
		subject.git(["add", "file.txt"]);
		const head = subject.commit("origin", "2026-10-20T12:00:00Z");
		assert.equal(await resolveDurabilityHead(subject.cwd), head);
		const output: string[] = [];
		const outcome = await boardCommand.run({
			args: [],
			options: { "--durability": true },
			cwd: subject.cwd,
			stdin: process.stdin,
			stdout: { write: (value) => output.push(String(value)) },
			stderr: process.stderr,
			now: () => new Date("2026-12-08T12:00:00Z"),
			json: false,
			quiet: false,
			verbose: false,
			offline: true,
		});
		assert.deepEqual(outcome, { value: null });
		assert.match(output.join(""), /30-day durability \(provisional\)/);
		const state = json<DurabilityState>(
			path.join(subject.cwd, ".tenet", "durability-state.json"),
		);
		const reduction = reduceDurability(
			state,
			[],
			[],
			"2026-12-08T12:00:00Z",
		);
		assert.match(renderDurability(durabilityView(reduction)), /Complete: yes/);
	} finally {
		subject.close();
	}
});
